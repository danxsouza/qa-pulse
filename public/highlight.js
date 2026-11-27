// Highlight only; the textarea remains the source of truth and is never modified.
const tokens = /(?:\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$))|(?:"(?:\\[\s\S]|[^"\\])*"?|'(?:\\[\s\S]|[^'\\])*'?|`(?:\\[\s\S]|[^`\\])*`?)|\b(?:import|export|from|default|function|const|let|var|return|if|else|for|while|do|switch|case|break|continue|throw|try|catch|finally|new|class|extends|async|await|typeof|instanceof|in|of|true|false|null|undefined|this)\b|\b(?:0[xX][\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/g;
const escapeHtml = text => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function highlightJavaScript(source) {
  let html = '', position = 0;
  for (const match of source.matchAll(tokens)) {
    const token = match[0];
    const kind = token.startsWith('//') || token.startsWith('/*') ? 'comment' : /^["'`]/.test(token) ? 'string' : /^\d/.test(token) ? 'number' : 'keyword';
    html += escapeHtml(source.slice(position, match.index)) + `<span class="syntax-${kind}">${escapeHtml(token)}</span>`;
    position = match.index + token.length;
  }
  return html + escapeHtml(source.slice(position));
}
