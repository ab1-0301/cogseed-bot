import type { ElicitRequestFormParams } from '@modelcontextprotocol/sdk/types.js';
import { useI18n } from '@/lib/i18n';

type Schema = ElicitRequestFormParams['requestedSchema'];

export function elicitationContent(form: HTMLFormElement, schema: Schema) {
  const data = new FormData(form);
  const content: Record<string, string | number | boolean | string[]> = Object.create(null);
  for (const [key, field] of Object.entries(schema.properties)) {
    const values = data.getAll('mcp-' + key).map(String);
    if (!values.length || values[0] === '') continue;
    const value = values[0]!;
    content[key] = field.type === 'array' ? values : field.type === 'boolean' ? value === 'true' :
      field.type === 'string' ? value : Number(value);
  }
  return content;
}

export function ElicitationFields({ schema }: { schema: Schema }) {
  const { t } = useI18n();
  return Object.entries(schema.properties).map(([key, field]) => {
    const name = 'mcp-' + key, required = schema.required?.includes(key);
    const common = { name, required, className: 'field w-full' };
    const options = field.type === 'boolean' ? [{ value: 'true', label: t('approval.yes') }, { value: 'false', label: t('approval.no') }] :
      'enum' in field ? field.enum.map((value, i) => ({ value, label: 'enumNames' in field ? field.enumNames?.[i] ?? value : value })) :
      'oneOf' in field ? field.oneOf.map(o => ({ value: o.const, label: o.title })) :
      field.type === 'array' ? ('enum' in field.items ? field.items.enum.map(value => ({ value, label: value })) :
        field.items.anyOf.map(o => ({ value: o.const, label: o.title }))) : undefined;
    return <label key={key} className="mt-2 grid gap-1 text-xs text-[var(--text-secondary)]">
      <span>{field.title || key}{required ? ' *' : ''}</span>
      {field.description && <span>{field.description}</span>}
      {options ? <select {...common} multiple={field.type === 'array'}
        defaultValue={field.type === 'array' ? field.default ?? [] : String(field.default ?? '')}>
        {field.type !== 'array' && <option value=""></option>}
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select> : field.type === 'number' || field.type === 'integer' ?
        <input {...common} type="number" min={field.minimum} max={field.maximum} step={field.type === 'integer' ? 1 : 'any'} defaultValue={field.default} /> :
        <input {...common} type={'format' in field && field.format === 'email' ? 'email' : 'text'}
          minLength={'minLength' in field ? field.minLength : undefined} maxLength={'maxLength' in field ? field.maxLength : undefined}
          defaultValue={String(field.default ?? '')} />}
    </label>;
  });
}
