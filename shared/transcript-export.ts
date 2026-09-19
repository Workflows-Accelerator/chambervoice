export interface FormattedTranscriptMessage {
  time?: string;
  role?: string;
  text: string;
}

export function formatTranscriptForClipboard(messages: FormattedTranscriptMessage[]): string {
  if (!Array.isArray(messages)) return '';

  return messages
    .filter((m) => m && typeof m.text === 'string' && m.text.trim().length > 0)
    .map((m) => {
      const trimmedText = m.text.trim();
      const timePrefix = m.time && m.time.trim() ? `[${m.time.trim()}] ` : '';
      if (m.role === 'tool' || trimmedText.startsWith('[')) {
        return `${timePrefix}${trimmedText}`;
      }
      const role = m.role || '';
      let speaker = role;
      if (role === 'user') speaker = 'User';
      else if (role === 'model') speaker = 'ChamberVoice';

      return speaker ? `${timePrefix}${speaker}: ${trimmedText}` : `${timePrefix}${trimmedText}`;
    })
    .join('\n\n');
}
