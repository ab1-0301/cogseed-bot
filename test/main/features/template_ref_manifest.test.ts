import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { buildTemplateRefManifest } from '../../../src/main/features/template_ref_manifest';
import { listRoleTemplates, validateRoleTemplateCatalog } from '../../../src/main/features/role_templates';
import { builtinCapabilityManifest } from '../../../src/main/features/agent_builtin_capabilities';
import { connectorCatalog } from '../../../src/main/features/connectors/catalog';

/**
 * S5 内置清单（交给 Hub 做模板引用的发布校验）。
 *
 * 钉住两件事：清单逐项来自客户端事实（不是手填），以及形态符合
 * `specs/010-hub-workspace-task-templates/contracts/builtin-template-refs.schema.json`。
 */

const ROOT = path.resolve(__dirname, '../../..');
const SCHEMA = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'specs/010-hub-workspace-task-templates/contracts/builtin-template-refs.schema.json'), 'utf8',
));
const INVENTORY = JSON.parse(fs.readFileSync(path.join(ROOT, 'resources/builtin/_manifest.json'), 'utf8')).inventory;

function build() {
  return buildTemplateRefManifest({ clientVersion: '9.9.9-test', inventory: INVENTORY });
}

/** 按 schema 的 required / properties / additionalProperties:false 检查对象（清单只用到这几条规则）。 */
function expectShape(obj: Record<string, unknown>, schema: { required: string[]; properties: Record<string, unknown> }, where: string) {
  for (const key of schema.required) expect(obj, `${where} 缺 ${key}`).toHaveProperty(key);
  for (const key of Object.keys(obj)) expect(Object.keys(schema.properties), `${where} 多出 ${key}`).toContain(key);
}

describe('template ref manifest', () => {
  it('role templates mirror the validated builtin catalog', () => {
    expect(validateRoleTemplateCatalog()).toEqual([]);
    const m = build();
    expect(m.role_templates).toEqual(listRoleTemplates().map((t) => ({
      template_id: t.template_id, version: t.version, name: t.name,
    })));
    expect(m.role_templates.length).toBeGreaterThan(0);
  });

  it('bundled agents and skills come from the gated builtin inventory, sorted by id', () => {
    const m = build();
    const ids = (list: Array<{ id: string }>) => list.map((x) => x.id);
    expect(ids(m.agents)).toEqual(ids(INVENTORY.marketplace_agents).sort());
    expect(ids(m.skills)).toEqual(ids(INVENTORY.marketplace_skills).sort());
    for (const a of m.agents) {
      expect(a.id).toMatch(/^[0-9a-f]{12}$/);
      expect(a.version).toBe(INVENTORY.marketplace_agents.find((x: { id: string }) => x.id === a.id).version);
    }
  });

  it('builtin capabilities and connector types mirror their registries', () => {
    const m = build();
    expect(m.builtin_capabilities.map((c) => c.id).sort())
      .toEqual(builtinCapabilityManifest().map((c) => c.id).sort());
    expect(m.connector_types.map((c) => c.id))
      .toEqual(connectorCatalog().map((c) => c.id).sort());
    expect(m.connector_types.map((c) => c.id)).toContain('tencent-meeting');
  });

  it('matches the contract schema', () => {
    const m = build() as unknown as Record<string, unknown>;
    expectShape(m, SCHEMA, 'manifest');
    expect(m.schema_version).toBe(SCHEMA.properties.schema_version.const);
    expect(m.client_version).toBe('9.9.9-test');
    const itemSchema = (key: string) => (SCHEMA.properties[key].$ref
      ? SCHEMA.$defs.bundledList.items
      : SCHEMA.properties[key].items);
    for (const key of ['role_templates', 'agents', 'skills', 'builtin_capabilities', 'connector_types']) {
      for (const item of m[key] as Array<Record<string, unknown>>) expectShape(item, itemSchema(key), key);
    }
  });

  it('is deterministic for the same input', () => {
    expect(JSON.stringify(build())).toBe(JSON.stringify(build()));
  });
});
