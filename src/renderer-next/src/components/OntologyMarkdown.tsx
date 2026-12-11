import { useMemo, useRef } from 'react';
import '../../../renderer/vendor/dompurify/purify.min.js';
import '../../../renderer/modules/dashboard.js';
import '../../../renderer/modules/utils.js';

type WikiKind = 'entity' | 'ontology' | 'skill';
type Reference = { kind: WikiKind | 'source'; target: string };

const inline = window as typeof window & {
  renderMarkdown(value: string): string;
  uiButton(options: { label: string; role: 'ghost'; className: string; attrs: Record<string, string> }): string;
};

function wikiReference(value: string): Reference {
  const prefixed = /^(skill|ontology):(.+)$/i.exec(value.trim());
  return prefixed ? { kind: prefixed[1].toLowerCase() as 'skill' | 'ontology', target: prefixed[2].trim() }
    : { kind: 'entity', target: value.trim() };
}

function referenceDocument(markdown: string, title: string) {
  const template = document.createElement('template');
  template.innerHTML = inline.renderMarkdown(markdown);
  const content = template.content;

  const leading = content.firstElementChild;
  if (leading?.tagName === 'H1' && leading.textContent?.trim() === title.trim()) leading.remove();
  for (const heading of content.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')) {
    heading.dataset.ontmdHeading = (heading.textContent ?? '')
      .replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/\[S\d+\]/g, '').trim();
  }
  for (const row of content.querySelectorAll<HTMLElement>('li')) {
    const tag = /^\s*\[(S\d+)\]/.exec(row.textContent ?? '')?.[1];
    if (tag) row.dataset.ontmdSource = tag;
  }

  const references: Reference[] = [];
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      return node.parentElement?.closest('pre,code,a,button,textarea')
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
  const textNodes: Text[] = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode as Text);
  for (const node of textNodes) {
    const raw = node.data;
    const pattern = /\[\[([^\]]+)\]\]|\[(S\d+)\]/g;
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const match of raw.matchAll(pattern)) {
      const ref: Reference = match[2] ? { kind: 'source', target: match[2] } : wikiReference(match[1]);
      if (!ref.target) continue;
      const source = ref.kind === 'source';
      const button = document.createElement('template');
      button.innerHTML = inline.uiButton({
        label: source ? `[${ref.target}]` : ref.target,
        className: source ? 'cognition-ontmd-cite' : `cognition-ontmd-wikilink is-${ref.kind}`,
        role: 'ghost',
        attrs: {
          'data-ontmd-ref': String(references.push(ref) - 1),
          ...(source ? { 'data-ontmd-cite': ref.target } : { 'data-ontmd-wikilink': ref.kind, 'data-ontmd-target': ref.target }),
        },
      });
      fragment.append(raw.slice(cursor, match.index), button.content);
      cursor = match.index + match[0].length;
    }
    if (cursor) {
      fragment.append(raw.slice(cursor));
      node.replaceWith(fragment);
    }
  }
  return { html: template.innerHTML, references };
}

export function OntologyMarkdown({ markdown, title, onOpenOntology, onOpenSkill }: {
  markdown: string;
  title: string;
  onOpenOntology?: (id: string) => void;
  onOpenSkill?: (skillId: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const { html, references } = useMemo(() => referenceDocument(markdown, title), [markdown, title]);
  return <div ref={host} className="cognition-ontmd-prose markdown-body" data-ontology-ontmd-prose
    dangerouslySetInnerHTML={{ __html: html }}
    onClick={event => {
      const button = event.target instanceof Element ? event.target.closest<HTMLElement>('button[data-ontmd-ref]') : null;
      const ref = button ? references[Number(button.dataset.ontmdRef)] : undefined;
      if (!ref) return;
      if (ref.kind === 'skill') { onOpenSkill?.(ref.target); return; }
      if (ref.kind === 'ontology') { onOpenOntology?.(ref.target); return; }
      const headings = Array.from(host.current?.querySelectorAll<HTMLElement>('[data-ontmd-heading]') ?? []);
      const target = ref.kind === 'source'
        ? host.current?.querySelector(`[data-ontmd-source="${ref.target}"]`)
        : headings.find(heading => heading.dataset.ontmdHeading === ref.target)
          ?? headings.find(heading => heading.dataset.ontmdHeading?.includes(ref.target));
      if (!target) return;
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('is-flash');
      window.setTimeout(() => target.classList.remove('is-flash'), 1_200);
    }} />;
}
