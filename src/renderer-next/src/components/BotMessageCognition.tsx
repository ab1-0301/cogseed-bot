import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { readCognitionDestination, readOntologyMd, rollbackOntologyMd, type CognitionDestination } from '../api/cognitionOntology';
import type { useI18n } from '../i18n';
import { SharedButton } from './SharedFormControls';

type Labels = ReturnType<typeof useI18n>['t'];
type Account = { current: number };
const version = z.number().int().positive();
const ontologyId = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
const rollback = z.object({ ontologyId, targetVersion: version, appliedVersion: version })
  .refine(hint => hint.appliedVersion === hint.targetVersion + 1);
const saveReceipt = z.object({
  target: z.literal('ontology'), id: z.string(), summary: z.string(), version,
  outcome: z.literal('ontology-saved'), mdRollback: rollback.optional(),
});
const citation = z.object({
  asset_id: z.string(), record_id: z.string().optional(), title: z.string(),
  home: z.enum(['ontology', 'skill']), version: z.string(),
});
const mdRef = /^md(?:(?:-(?:rule|entity|concept)):([A-Za-z0-9_-]{1,120}):[^\x00-\x1f\x7f/\\@\[\]]{1,160}|:([A-Za-z0-9_-]{1,120}))$/;

type Rollback = z.output<typeof rollback>;
type UndoState = 'checking' | 'ready' | 'working' | 'done' | 'blocked' | 'error';

function undoState(doc: Awaited<ReturnType<typeof readOntologyMd>>, hint: Rollback): UndoState {
  if (doc.versions.some(entry => entry.version === hint.appliedVersion + 1
      && entry.summary === `回退到 v${hint.targetVersion}`)) return 'done';
  return doc.parsed.meta.version === hint.appliedVersion ? 'ready' : 'blocked';
}

function OntologyUndo({ hint, t, account }: { hint: Rollback; t: Labels; account: Account }) {
  const [state, setState] = useState<UndoState>('checking');
  const mounted = useRef(false);
  const { ontologyId, targetVersion, appliedVersion } = hint;

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    const generation = account.current;
    const current = () => !cancelled && account.current === generation;
    setState('checking');
    void readOntologyMd(ontologyId).then(doc => {
      if (current()) setState(undoState(doc, { ontologyId, targetVersion, appliedVersion }));
    }, () => { if (current()) setState('error'); });
    return () => { cancelled = true; mounted.current = false; };
  }, [account, ontologyId, targetVersion, appliedVersion]);

  const undo = async () => {
    if (state !== 'ready' && state !== 'error') return;
    const generation = account.current;
    const current = () => mounted.current && account.current === generation;
    setState('working');
    try {
      const doc = await readOntologyMd(ontologyId);
      if (!current()) return;
      const next = undoState(doc, hint);
      if (next !== 'ready') { setState(next); return; }
      await rollbackOntologyMd(doc, targetVersion);
      if (current()) setState('done');
    } catch (cause) {
      if (!current()) return;
      const code = (cause as { code?: string })?.code;
      setState(code === 'baseline_changed' || code === 'not_found' || code === 'version_conflict' ? 'blocked' : 'error');
    }
  };

  return <>
    <SharedButton role="ghost" className="text-button" label={state === 'done'
      ? t('chat.cognition_save.undo_done') : t('chat.cognition_save.undo')}
      disabled={state !== 'ready' && state !== 'error'} onClick={() => void undo()}
      attrs={{ 'data-thread-ontology-undo': ontologyId, 'aria-busy': state === 'checking' || state === 'working' ? 'true' : undefined }} />
    {state === 'blocked' && <span role="status">{t('chat.cognition_save.undo_blocked')}</span>}
    {state === 'error' && <span role="alert">{t('chat.cognition_save.undo_failed')}</span>}
  </>;
}

export function BotMessageCognition({ message, text, t, account, onOpen }: {
  message: Record<string, unknown>;
  text: string;
  t: Labels;
  account: Account;
  onOpen: (destination: CognitionDestination) => void;
}) {
  const [error, setError] = useState(false);
  const request = useRef(0);
  useEffect(() => () => { request.current += 1; }, []);

  const open = async (id: string, version?: number) => {
    const token = ++request.current;
    const generation = account.current;
    const current = () => request.current === token && account.current === generation;
    setError(false);
    try {
      const destination = await readCognitionDestination(id, version);
      if (current()) onOpen(destination);
    } catch {
      if (current()) setError(true);
    }
  };

  const parts: Array<string | ReturnType<typeof citationButton>> = [];
  const inlineIds = new Set<string>();
  function citationButton(id: string, label: string, version?: number, key = id) {
    return <SharedButton key={key} role="ghost" className="text-button" label={label}
      attrs={{ 'data-thread-ontology-citation': id }} onClick={() => void open(id, version)} />;
  }
  let offset = 0;
  for (const marker of text.matchAll(/\[\[ontology:([A-Za-z0-9_-]{1,120})\/([^\[\]@\n]{1,296})@([1-9]\d{0,8})\]\]/g)) {
    const [match, moduleId, recordId, rawVersion] = marker;
    const ref = mdRef.exec(recordId);
    if (!ref || (ref[1] ?? ref[2]) !== moduleId) continue;
    parts.push(text.slice(offset, marker.index), citationButton(recordId, t('chat.ontology_citation_open'),
      Number(rawVersion), String(marker.index)));
    inlineIds.add(recordId);
    offset = marker.index + match.length;
  }
  parts.push(text.slice(offset));

  const citations = Array.isArray(message.recall_citations) ? message.recall_citations : [];
  const receipts = Array.isArray(message.cognition_save_receipts) ? message.cognition_save_receipts : [];
  const visibleCitations = citations.flatMap(row => {
    const parsed = citation.safeParse(row);
    if (!parsed.success) return [];
    const item = parsed.data;
    const id = item.home === 'skill' ? item.asset_id : item.record_id ?? item.asset_id;
    if (inlineIds.has(id) || (item.home === 'ontology' && !mdRef.test(id))) return [];
    inlineIds.add(id);
    const pinned = item.home === 'ontology' && /^[1-9]\d{0,8}$/.test(item.version) ? Number(item.version) : undefined;
    return [citationButton(id, item.title, pinned)];
  });
  return <>
    <p className="message-body">{parts}</p>
    {visibleCitations}
    {receipts.map((row, index) => {
      const parsed = saveReceipt.safeParse(row);
      if (!parsed.success || !mdRef.test(parsed.data.id)) return null;
      const receipt = parsed.data;
      const hint = receipt.mdRollback;
      return <div key={`${receipt.id}:${receipt.version}:${index}`} className="message-meta" data-thread-ontology-receipt>
        <span>{t('chat.cognition_save.ontology_saved')} · v{receipt.version}{receipt.summary && ` · ${receipt.summary}`}</span>
        <SharedButton role="ghost" className="text-button" label={t('chat.cognition_save.open_ontology')}
          onClick={() => void open(receipt.id, receipt.version)} />
        {hint && receipt.id === `md:${hint.ontologyId}` && receipt.version === hint.appliedVersion &&
          <OntologyUndo hint={hint} t={t} account={account} />}
      </div>;
    })}
    {error && <p className="message-body" role="alert">{t('chat.cognition_save.link_unavailable')}</p>}
  </>;
}
