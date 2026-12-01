// Rich text editor with an inline formatting toolbar (bold/italic/underline/link/lists/headings/colour).
import { useEffect, useRef, useState } from 'react';
import { Button } from '../ui';
import { safeHtml } from '../pages/editor-model';

const exec = (cmd: string, val?: string) => { try { document.execCommand('styleWithCSS', false, 'true'); } catch { /* */ } document.execCommand(cmd, false, val); };

export function RichText({ value, onChange, label }: { value: string; onChange: (v: string) => void; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const saved = useRef<Range | null>(null);
  const [src, setSrc] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const last = useRef(value);
  useEffect(() => { if (ref.current && value !== last.current) { ref.current.innerHTML = safeHtml(value ?? ''); last.current = value; } }, [value]);
  useEffect(() => { if (ref.current) ref.current.innerHTML = safeHtml(value ?? ''); }, [src]);
  const emit = () => { const h = (ref.current?.innerHTML ?? '').replace(/<div><br><\/div>/g, '<br>'); last.current = h; onChange(h); };
  const keep = () => { const s = window.getSelection(); if (s && s.rangeCount && ref.current?.contains(s.anchorNode)) saved.current = s.getRangeAt(0).cloneRange(); };
  const restore = () => { const s = window.getSelection(); if (saved.current && s) { s.removeAllRanges(); s.addRange(saved.current); } ref.current?.focus(); };
  const run = (cmd: string, val?: string) => { restore(); exec(cmd, val); emit(); keep(); };
  const T = (l: string, title: string, f: () => void, st?: any) => <button type="button" key={title} className="rt-b" title={title} aria-label={title} style={st} onMouseDown={(e) => { e.preventDefault(); keep(); }} onClick={f}>{l}</button>;
  return <div className="rt">
    {label && <div className="lbl">{label}</div>}
    <div className="rt-bar" role="toolbar" aria-label="Text formatting">
      <select aria-label="Paragraph style" className="rt-sel" value="" onMouseDown={keep} onChange={(e) => { if (e.target.value) run('formatBlock', e.target.value); e.target.value = ''; }}>
        <option value="">Style…</option><option value="P">Paragraph</option><option value="H1">Heading 1</option><option value="H2">Heading 2</option><option value="H3">Heading 3</option><option value="H4">Heading 4</option><option value="BLOCKQUOTE">Quote</option></select>
      {T('B', 'Bold', () => run('bold'), { fontWeight: 800 })}{T('I', 'Italic', () => run('italic'), { fontStyle: 'italic' })}{T('U', 'Underline', () => run('underline'), { textDecoration: 'underline' })}{T('S', 'Strikethrough', () => run('strikeThrough'), { textDecoration: 'line-through' })}
      {T('• List', 'Bulleted list', () => run('insertUnorderedList'))}{T('1. List', 'Numbered list', () => run('insertOrderedList'))}
      {T('⇤', 'Align left', () => run('justifyLeft'))}{T('↔', 'Align center', () => run('justifyCenter'))}{T('⇥', 'Align right', () => run('justifyRight'))}
      <label className="rt-b" title="Text colour" style={{ position: 'relative' }}>A<input type="color" aria-label="Text colour" defaultValue="#e8590c" onMouseDown={keep} onChange={(e) => run('foreColor', e.target.value)} style={{ position: 'absolute', inset: 0, opacity: 0, width: '100%', cursor: 'pointer' }} /></label>
      {T('🔗', 'Insert link', () => setLink('https://'))}{T('⛓', 'Remove link', () => run('unlink'))}{T('Tx', 'Clear formatting', () => run('removeFormat'))}
      <button type="button" className={`rt-b ${src ? 'on' : ''}`} onClick={() => setSrc(!src)} title="Edit HTML source">{'</>'}</button>
    </div>
    {link !== null && <div className="row gap-s rt-link"><input className="inp" aria-label="Link URL" autoFocus value={link} onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { run('createLink', link); setLink(null); } }} /><Button size="sm" variant="primary" onClick={() => { run('createLink', link); setLink(null); }}>Apply</Button><Button size="sm" onClick={() => setLink(null)}>Cancel</Button></div>}
    {src ? <textarea className="inp code" rows={10} aria-label="HTML source" value={value ?? ''} onChange={(e) => { last.current = e.target.value; onChange(e.target.value); }} />
      : <div ref={ref} className="rt-area inp" contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label={label ?? 'Rich text'} onInput={emit} onBlur={() => { keep(); emit(); }} onKeyUp={keep} onMouseUp={keep} />}
  </div>;
}
