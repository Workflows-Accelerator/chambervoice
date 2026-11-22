/**
 * The shipped stylesheet against both host themes, measured rather than
 * eyeballed.
 *
 * The hostile review found the panel painted a dark sheet over a light host,
 * white-on-blue at 2.90:1, and white-on-red at 3.76:1. The repair gives every
 * colour a host token, so this test resolves the panel's own token map against
 * the installed host's light and dark palettes and asserts the pairs a person
 * actually reads. Both modes run the same assertions: a light-theme regression
 * fails the suite exactly as a dark one does.
 *
 * `--primary-foreground` is the one host pair the panel overrides: the light
 * palette pairs near-white with a mid-tone orange at 3.4:1, so the light block
 * uses the host foreground on that fill instead.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { HOST_THEMES } from './helpers/host-theme.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTML = fs.readFileSync(path.join(HERE, '..', 'panel', 'index.html'), 'utf8');
const STYLE = HTML.match(/<style>([\s\S]*?)<\/style>/)[1];

const channel = (value) => {
  const v = value / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const hexToRgb = (value) => {
  let digits = value.replace('#', '');
  if (digits.length === 3) digits = digits.split('').map((digit) => digit + digit).join('');
  return [0, 2, 4].map((offset) => parseInt(digits.slice(offset, offset + 2), 16));
};
function ratio(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
function composite(color, background) {
  const alpha = color.alpha ?? 1;
  return color.rgb.map((value, index) => Math.round(value * alpha + background[index] * (1 - alpha)));
}
const show = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/** Host CSS variable name → `theme.tokens` key the host sends. */
const TOKEN = {
  '--surface-background': 'background',
  '--surface-elevated': 'elevated',
  '--surface-elevated-foreground': 'elevatedForeground',
  '--surface-foreground': 'foreground',
  '--surface-muted': 'mutedSurface',
  '--surface-muted-foreground': 'muted',
  '--surface-subtle': 'subtle',
  '--interactive-border': 'border',
  '--interactive-hover': 'hover',
  '--interactive-active': 'active',
  '--interactive-selection': 'selection',
  '--interactive-focus-ring': 'focus',
  '--primary': 'primary',
  '--primary-foreground': 'primaryForeground',
  '--primary-text': 'primaryText',
  '--status-success': 'success',
  '--status-warning': 'warning',
  '--status-error': 'error',
  '--status-info': 'info',
  '--success-text': 'successText',
  '--warning-text': 'warningText',
  '--error-text': 'errorText',
  '--info-text': 'infoText',
  '--radius': 'radius',
  '--font-sans': 'font',
  '--font-mono': 'mono',
};

function declarations(block) {
  const out = new Map();
  const withoutComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of withoutComments.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    out.set(match[1], match[2].replace(/\s+/g, ' ').trim());
  }
  return out;
}

const rootBlock = STYLE.match(/:root\s*\{([\s\S]*?)\n    \}/)[1];
const lightBlock = STYLE.match(/:root\[data-oc-theme="light"\]\s*\{([\s\S]*?)\n    \}/)[1];
const ROOT = declarations(rootBlock);
const LIGHT = declarations(lightBlock);

/** Resolve one panel custom property to an sRGB triple plus alpha. */
function resolve(name, mode, seen = new Set()) {
  assert.ok(!seen.has(name), `token cycle at ${name}`);
  seen.add(name);
  const raw = (mode === 'light' && LIGHT.get(name)) || ROOT.get(name);
  assert.ok(raw, `panel/index.html declares ${name}`);
  return evaluate(raw, mode, seen);
}

function evaluate(raw, mode, seen) {
  const tokens = HOST_THEMES[mode].tokens;
  const mix = raw.match(/^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%,\s*transparent\)$/);
  if (mix) {
    const inner = evaluate(mix[1], mode, seen);
    return { rgb: inner.rgb, alpha: inner.alpha * (Number(mix[2]) / 100) };
  }
  const variable = raw.match(/^var\((--[\w-]+)(?:,\s*(.+))?\)$/);
  if (variable) {
    const hostValue = tokens[TOKEN[variable[1]]];
    if (hostValue) return { rgb: hexToRgb(hostValue), alpha: 1 };
    assert.ok(variable[2], `${variable[1]} has no host value and no fallback`);
    return evaluate(variable[2].trim(), mode, seen);
  }
  if (/^#[0-9a-f]{3,8}$/i.test(raw)) return { rgb: hexToRgb(raw), alpha: 1 };
  return null;
}

function rule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = STYLE.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\n    \\}`));
  assert.ok(match, `panel/index.html has no rule for ${selector}`);
  return match[1];
}

for (const mode of ['light', 'dark']) {
  describe(`the shipped stylesheet in the host's ${mode} theme`, () => {
    const surface = resolve('--bg', mode);
    const surfaces = ['--bg', '--surf', '--surf-muted', '--surface-subtle'].map((name) => ({
      name,
      rgb: resolve(name, mode).rgb,
    }));

    test('the accent and focus ring are the host tokens, never a literal', () => {
      assert.deepEqual(resolve('--accent', mode).rgb, hexToRgb(HOST_THEMES[mode].tokens.primary));
      assert.deepEqual(resolve('--focus', mode).rgb, hexToRgb(HOST_THEMES[mode].tokens.focus));
    });

    test('body and faint text clear 4.5:1 on every panel surface', () => {
      for (const { name, rgb } of surfaces) {
        for (const token of ['--txt', '--txt-muted']) {
          const text = resolve(token, mode);
          const measured = ratio(composite(text, rgb), rgb);
          assert.ok(measured >= 4.5, `${token} on ${name} in ${mode} is ${measured.toFixed(2)}:1`);
        }
        const faint = resolve('--txt-faint', mode);
        const measured = ratio(composite(faint, rgb), rgb);
        assert.ok(measured >= 4.5, `--txt-faint on ${name} in ${mode} is ${measured.toFixed(2)}:1`);
      }
    });

    test('filled accent and danger controls carry a 4.5:1 label', () => {
      const accent = resolve('--accent', mode).rgb;
      const onAccent = composite(resolve('--on-accent', mode), accent);
      assert.ok(
        ratio(onAccent, accent) >= 4.5,
        `on-accent ${show(onAccent)} on primary ${show(accent)} in ${mode} is ${ratio(onAccent, accent).toFixed(2)}:1`,
      );
      const danger = resolve('--err', mode).rgb;
      const onDanger = composite(resolve('--on-danger', mode), danger);
      assert.ok(
        ratio(onDanger, danger) >= 4.5,
        `on-danger ${show(onDanger)} on error ${show(danger)} in ${mode} is ${ratio(onDanger, danger).toFixed(2)}:1`,
      );
    });

    test('the surfaces the review called dark-on-dark now use host tokens', () => {
      assert.match(rule('.sheet'), /background:[\s\S]*var\(--surf\)/);
      assert.match(rule('.transcript-box'), /background: var\(--surface-subtle\)/);
      assert.match(rule('.pill-btn.primary'), /background: var\(--accent\)/);
      assert.match(rule('.message-bubble.user'), /background: var\(--accent\)/);
      assert.match(rule('.icon-btn:hover'), /background: var\(--hover\)/);
      assert.match(STYLE, /button:focus-visible,[\s\S]*outline: 2px solid var\(--focus\)/);
    });

    test('no literal colour lives outside the token map', () => {
      const withoutTokens = STYLE.replace(rootBlock, '').replace(lightBlock, '');
      const literals = withoutTokens.match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi) ?? [];
      assert.deepEqual(literals, [], `literal colours outside the token map: ${literals.join(', ')}`);
    });
  });
}
