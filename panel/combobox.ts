/**
 * One selector, two modes: a choice list and an editable suggestion field.
 *
 * The panel had one native `<select>` for Scope, one for Provider, and two
 * plain text inputs for Model and Voice. The owner asked for one control across
 * all four surfaces, and the review fixed the contract the control has to keep:
 * type-ahead (a letter selects on a native-like list, or only highlights where a
 * keystroke must never commit), a visible focus ring, Escape that closes only
 * this popup, and free text that typing alone never replaces: only a row the
 * person highlighted or pressed is allowed to overwrite it.
 *
 * So the control stays on the element the person is already looking at: focus
 * never moves into the popup. `role="combobox"` with `aria-activedescendant`
 * describes the highlighted row while the trigger or input keeps focus. A press
 * inside the popup is prevented from blurring that control, which is what makes
 * a mouse selection land; the row itself is never a tab stop.
 *
 * This module knows nothing about providers, scopes or the service. It holds a
 * value, paints a label, and reports a choice.
 */

export interface ComboboxOption {
  id: string;
  label: string;
  /** Small, non-essential note beside the label, e.g. "default". */
  hint?: string;
}

export type ComboboxKind = 'choice' | 'editable';

/** What a printable key does while the list is closed. */
export type ComboboxTypeAhead = 'select' | 'highlight';

export interface ComboboxConfig {
  /** The trigger (choice) or the text input (editable). */
  control: HTMLElement;
  kind: ComboboxKind;
  /** The visible label that names this control and its listbox. */
  labelId: string;
  options?: ComboboxOption[];
  value?: string;
  placeholder?: string;
  /** Optional mouse affordance beside an editable input. */
  toggle?: HTMLElement | null;
  /** Called after a value is chosen, never while merely navigating. */
  onSelect?: (id: string) => void;
  /**
   * `select` commits the first prefix match, the way a native `<select>` does.
   * `highlight` opens the list and highlights the match instead, so only Enter
   * or a press can change the value. Scope uses `highlight`: a letter must never
   * widen what a live call can reach on its own.
   */
  typeAhead?: ComboboxTypeAhead;
}

export interface ComboboxHandle {
  setValue(value: string): void;
  getValue(): string;
  setOptions(options: ComboboxOption[]): void;
  setDisabled(disabled: boolean): void;
  close(): void;
  isOpen(): boolean;
}

let sequence = 0;

function uid(prefix: string): string {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

function findOption(options: ComboboxOption[], id: string | null): ComboboxOption | null {
  if (id === null) return null;
  return options.find((option) => option.id === id) ?? null;
}

export function mountCombobox(config: ComboboxConfig): ComboboxHandle {
  const { control, kind, labelId } = config;
  const input = kind === 'editable' ? (control as HTMLInputElement) : null;
  const toggle = config.toggle ?? null;
  const typeAheadMode: ComboboxTypeAhead = config.typeAhead ?? 'select';

  let options = config.options ? [...config.options] : [];
  let value = config.value ?? options[0]?.id ?? '';
  let expanded = false;
  let activeId: string | null = value;
  let disabled = false;
  let popup: HTMLDivElement | null = null;
  /** What the editable field has typed, independent of the committed value. */
  let query = '';
  let typeBuffer = '';
  let typeTimer: ReturnType<typeof setTimeout> | null = null;

  control.setAttribute('role', 'combobox');
  control.setAttribute('aria-haspopup', 'listbox');
  control.setAttribute('aria-expanded', 'false');
  control.setAttribute('aria-labelledby', labelId);

  if (input) {
    control.setAttribute('aria-autocomplete', 'list');
    input.autocomplete = 'off';
    if (config.placeholder) input.placeholder = config.placeholder;
  } else if (!control.hasAttribute('tabindex')) {
    control.setAttribute('tabindex', '0');
  }

  /**
   * The one visible value node, created for a control whose markup is bare.
   * Cached because a fake DOM's `querySelector` always answers null; a browser
   * finds the markup span on the first call and never creates one.
   */
  let valueEl: HTMLElement | null = null;

  function valueNode(): HTMLElement {
    if (valueEl) return valueEl;
    const found = control.querySelector<HTMLElement>('.cv-trigger-value');
    if (found) {
      valueEl = found;
      return found;
    }
    const created = document.createElement('span');
    created.className = 'cv-trigger-value';
    control.appendChild(created);
    valueEl = created;
    return created;
  }

  /**
   * Paint the one visible value. No `title` is written: on the scope trigger it
   * would shadow the bar's own tooltip, which is where the pending, unconfirmed
   * and holding sentences are shown, and the trigger has no truncation the
   * browser's default ellipsis plus the list cannot already explain.
   */
  function paintValue(): void {
    if (input) {
      if (input.value !== value) input.value = value;
      return;
    }
    const item = findOption(options, value);
    valueNode().textContent = item ? item.label : value || config.placeholder || 'Select';
  }

  /** The rows on screen: an editable field filters; a choice list does not. */
  function visibleOptions(): ComboboxOption[] {
    if (kind !== 'editable') return options;
    const needle = query.trim().toLowerCase();
    if (!needle) return options;
    return options.filter(
      (option) =>
        option.label.toLowerCase().includes(needle) || option.id.toLowerCase().includes(needle),
    );
  }

  function setActive(id: string | null): void {
    activeId = id;
    if (!popup) {
      control.removeAttribute('aria-activedescendant');
      return;
    }
    const rows = Array.from(popup.querySelectorAll<HTMLElement>('.cv-option'));
    let activeRow: HTMLElement | null = null;
    for (const row of rows) {
      if (id !== null && row.getAttribute('data-id') === id) {
        row.setAttribute('data-active', 'true');
        activeRow = row;
      } else {
        row.removeAttribute('data-active');
      }
    }
    if (activeRow) {
      control.setAttribute('aria-activedescendant', activeRow.id);
      // A list taller than its max height must follow the highlight, or the
      // keyboard moves past rows the person cannot see. The fake DOM has no
      // layout, so this is a real-browser behaviour only.
      if (typeof activeRow.scrollIntoView === 'function') {
        activeRow.scrollIntoView({ block: 'nearest' });
      }
    } else {
      control.removeAttribute('aria-activedescendant');
    }
  }

  function makeRow(option: ComboboxOption, index: number): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'cv-option';
    row.id = `${popup?.id ?? 'cv-popup'}-option-${index}`;
    row.setAttribute('role', 'option');
    row.setAttribute('data-id', option.id);
    row.setAttribute('aria-selected', option.id === value ? 'true' : 'false');
    row.title = option.label;

    const label = document.createElement('span');
    label.className = 'cv-option-label';
    label.textContent = option.label;
    row.appendChild(label);

    if (option.hint) {
      const hint = document.createElement('span');
      hint.className = 'cv-option-hint';
      hint.textContent = option.hint;
      row.appendChild(hint);
    }

    const check = document.createElement('span');
    check.className = 'cv-check';
    check.setAttribute('aria-hidden', 'true');
    check.textContent = '✓';
    row.appendChild(check);

    // A press inside a row must not blur the trigger/input: in a browser the
    // blur fires `focusout`, which closes the list before the click lands. The
    // guard is on the row rather than the popup so the list's own scrollbar
    // still works.
    row.addEventListener('mousedown', (event) => event.preventDefault());
    row.addEventListener('pointerenter', () => {
      if (!disabled) setActive(option.id);
    });
    row.addEventListener('click', () => {
      if (!disabled) pick(option.id);
    });
    return row;
  }

  function paintOptions(): void {
    if (!popup) return;
    for (const child of Array.from(popup.children)) popup.removeChild(child);

    const visible = visibleOptions();
    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cv-empty';
      empty.textContent =
        kind === 'editable' ? 'No matches — the typed value is kept.' : 'No matches';
      popup.appendChild(empty);
      setActive(null);
      return;
    }

    visible.forEach((option, index) => popup?.appendChild(makeRow(option, index)));

    // A choice list starts on its current value, like a native select. An
    // editable field starts with nothing highlighted, so Enter can never
    // replace typed text with a suggestion the person did not choose.
    if (kind === 'editable') {
      if (!findOption(visible, activeId)) activeId = null;
    } else if (!findOption(visible, activeId)) {
      activeId = visible[0]?.id ?? null;
    }
    setActive(activeId);
    // Filtering after the list is open changes how tall it is, so the height
    // decision has to be made again with the rows that are actually there.
    if (expanded) place();
  }

  /**
   * Where the fixed list lives. Appending it to `document.body` puts it outside
   * the sheet that owns the control, and a sheet is an `aria-modal` dialog:
   * assistive technology is told to ignore everything else in the document, so
   * the rows would be announced to nobody and `aria-activedescendant` would
   * point at a node outside the modal. The list goes inside the dialog that
   * holds the control; the scope trigger has no dialog and keeps the body.
   */
  function popupHost(): HTMLElement {
    const dialog =
      typeof control.closest === 'function'
        ? (control.closest('[role="dialog"]') as HTMLElement | null)
        : null;
    return dialog ?? document.body;
  }

  /** Place the fixed popup against the viewport, never off the panel edge. */
  function place(): void {
    if (!popup) return;
    // A previous placement may have capped the height for a spot with no room
    // left; this placement decides again from the stylesheet's own maximum.
    popup.style.maxHeight = '';
    const rect = control.getBoundingClientRect();
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 360;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 640;
    const pad = 8;
    const width = Math.min(
      Math.max(Math.round(rect.width), 160),
      Math.max(160, viewportWidth - pad * 2),
    );
    popup.style.minWidth = `${width}px`;

    let left = rect.left;
    if (left + width > viewportWidth - pad) left = viewportWidth - width - pad;
    if (left < pad) left = pad;
    popup.style.left = `${Math.round(left)}px`;

    const top = rect.bottom + 4;
    popup.style.top = `${Math.round(top)}px`;
    const height = popup.offsetHeight;
    if (height > 0 && top + height > viewportHeight - pad) {
      const above = rect.top - height - 4;
      if (above >= pad) popup.style.top = `${Math.round(above)}px`;
      else popup.style.maxHeight = `${Math.max(96, viewportHeight - top - pad)}px`;
    }
  }

  /**
   * Open the list. Typing passes `filtered` so the rows match what was typed;
   * every other way in (a click, the chevron, ArrowDown) shows the whole list,
   * because the field already holds the current id and filtering on it would
   * leave one row to browse.
   */
  function open(filtered = false): void {
    if (expanded || disabled) return;
    if (input) query = filtered ? input.value : '';
    // Nothing is highlighted until the person moves the highlight themselves.
    if (kind === 'editable') activeId = null;

    popup = document.createElement('div');
    popup.className = 'cv-popup';
    popup.id = uid('cv-popup');
    popup.setAttribute('role', 'listbox');
    popup.setAttribute('aria-labelledby', labelId);
    popup.setAttribute('tabindex', '-1');
    popupHost().appendChild(popup);

    paintOptions();
    place();
    expanded = true;
    control.setAttribute('aria-expanded', 'true');
    control.setAttribute('aria-controls', popup.id);
    toggle?.setAttribute('aria-expanded', 'true');
  }

  function close(): void {
    if (!expanded) return;
    expanded = false;
    if (popup) popup.remove();
    popup = null;
    query = '';
    activeId = value;
    control.setAttribute('aria-expanded', 'false');
    control.removeAttribute('aria-controls');
    control.removeAttribute('aria-activedescendant');
    toggle?.setAttribute('aria-expanded', 'false');
  }

  function pick(id: string): void {
    const item = findOption(options, id);
    if (!item || disabled) return;
    value = item.id;
    if (input) input.value = item.id;
    close();
    paintValue();
    control.focus();
    config.onSelect?.(item.id);
  }

  function move(step: 'next' | 'previous' | 'first' | 'last'): void {
    const visible = visibleOptions();
    if (visible.length === 0) return;
    const index = visible.findIndex((option) => option.id === activeId);
    if (index === -1) {
      const fallback = step === 'previous' || step === 'last' ? visible[visible.length - 1] : visible[0];
      setActive(fallback?.id ?? null);
      return;
    }
    const nextIndex =
      step === 'next'
        ? Math.min(visible.length - 1, index + 1)
        : step === 'previous'
          ? Math.max(0, index - 1)
          : step === 'first'
            ? 0
            : visible.length - 1;
    setActive(visible[nextIndex]?.id ?? null);
  }

  /**
   * Native select type-ahead: a prefix narrows the list, and one letter pressed
   * while the list is closed commits the first match. A control that must not
   * change its value from a keystroke asks for `highlight` instead, where the
   * same letter opens the list and only moves the highlight.
   */
  function typeAhead(char: string): void {
    typeBuffer += char.toLowerCase();
    if (typeTimer) clearTimeout(typeTimer);
    typeTimer = setTimeout(() => {
      typeBuffer = '';
    }, 600);

    let candidates = options.filter(
      (option) =>
        option.label.toLowerCase().startsWith(typeBuffer) ||
        option.id.toLowerCase().startsWith(typeBuffer),
    );
    if (candidates.length === 0 && typeBuffer.length > 1) {
      typeBuffer = char.toLowerCase();
      candidates = options.filter(
        (option) =>
          option.label.toLowerCase().startsWith(typeBuffer) ||
          option.id.toLowerCase().startsWith(typeBuffer),
      );
    }
    const match = candidates[0];
    if (!match) return;
    if (expanded) {
      setActive(match.id);
      return;
    }
    if (typeAheadMode === 'highlight') {
      // Open first, so the match has a row to be described by; the value, the
      // request and the confirmed boundary all stay as they were.
      open();
      setActive(match.id);
      return;
    }
    value = match.id;
    paintValue();
    config.onSelect?.(match.id);
  }

  function onKey(event: KeyboardEvent): void {
    if (disabled) return;
    const key = typeof event.key === 'string' ? event.key : '';

    if (key === 'Escape') {
      // Only this popup closes. The settings sheet's document handler must not
      // also see the key; when no popup is open the key is left alone and the
      // sheet closes as it always did.
      if (expanded) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
      return;
    }

    if (key === 'Tab') {
      if (expanded) close();
      return;
    }

    if (kind === 'editable') {
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault();
        // Opening and moving in the same press: an editable list starts with
        // nothing highlighted, so opening alone would look like a no-op.
        if (!expanded) open();
        move(key === 'ArrowDown' ? 'next' : 'previous');
        return;
      }
      if (key === 'Enter' && expanded) {
        event.preventDefault();
        if (activeId !== null && findOption(visibleOptions(), activeId)) pick(activeId);
        else close();
      }
      return;
    }

    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      event.preventDefault();
      if (!expanded) {
        open();
        if (key === 'Home' || key === 'End') {
          const visible = visibleOptions();
          const target = key === 'Home' ? visible[0] : visible[visible.length - 1];
          setActive(target?.id ?? null);
        } else {
          move(key === 'ArrowDown' ? 'next' : 'previous');
        }
      } else {
        move(
          key === 'ArrowDown'
            ? 'next'
            : key === 'ArrowUp'
              ? 'previous'
              : key === 'Home'
                ? 'first'
                : 'last',
        );
      }
      return;
    }

    if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      if (!expanded) open();
      else if (activeId !== null) pick(activeId);
      return;
    }

    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      typeAhead(key);
    }
  }

  function onInput(): void {
    if (disabled || !input) return;
    value = input.value;
    query = input.value;
    if (!expanded) open(true);
    else paintOptions();
  }

  function onFocusOut(event: FocusEvent): void {
    if (!expanded) return;
    const to = event.relatedTarget as Node | null;
    if (to && (control.contains(to) || (popup && popup.contains(to)))) return;
    close();
  }

  control.addEventListener('keydown', onKey);
  control.addEventListener('focusout', onFocusOut);

  if (kind === 'choice') {
    control.addEventListener('click', () => {
      if (disabled) return;
      control.focus();
      if (expanded) close();
      else open();
    });
  } else {
    control.addEventListener('input', onInput);
    control.addEventListener('click', () => {
      if (disabled) return;
      if (!expanded) open();
    });
  }

  if (toggle) {
    toggle.addEventListener('mousedown', (event) => event.preventDefault());
    toggle.addEventListener('click', () => {
      if (disabled) return;
      if (expanded) close();
      else {
        open();
        control.focus();
      }
    });
  }

  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!expanded) return;
      const target = event.target as Node | null;
      if (target && (control.contains(target) || (popup && popup.contains(target)))) return;
      // The toggle is outside the control, so a press on it must not count as
      // an outside press; otherwise its own click reopens what this closed.
      if (target && toggle?.contains(target)) return;
      close();
    },
    true,
  );

  window.addEventListener('resize', () => {
    if (expanded) close();
  });
  window.addEventListener(
    'scroll',
    (event) => {
      if (!expanded) return;
      const target = event.target as Node | null;
      if (popup && target && popup.contains(target)) return;
      close();
    },
    true,
  );

  function setValue(next: string): void {
    value = next;
    if (!expanded) activeId = next;
    paintValue();
    if (expanded) paintOptions();
  }

  function setOptions(next: ComboboxOption[]): void {
    options = [...next];
    if (expanded) paintOptions();
    else paintValue();
  }

  function setDisabled(next: boolean): void {
    disabled = next;
    if (next) control.setAttribute('aria-disabled', 'true');
    else control.removeAttribute('aria-disabled');
    control.classList.toggle('is-disabled', next);
    if (input) input.disabled = next;
    else control.setAttribute('tabindex', next ? '-1' : '0');
    if (toggle) (toggle as HTMLButtonElement).disabled = next;
    if (next) close();
  }

  if (kind === 'choice') {
    // `main.ts` and the frame tests read and write `.value` / `.disabled` on the
    // same element the native select used. Keeping those properties means the
    // control swap does not also rewrite every caller.
    Object.defineProperty(control, 'value', {
      configurable: true,
      get: () => value,
      set: (next: unknown) => setValue(String(next ?? '')),
    });
    Object.defineProperty(control, 'disabled', {
      configurable: true,
      get: () => disabled,
      set: (next: unknown) => setDisabled(Boolean(next)),
    });
  }

  paintValue();

  return {
    setValue,
    getValue: () => value,
    setOptions,
    setDisabled,
    close,
    isOpen: () => expanded,
  };
}
