import assert from 'node:assert/strict';
import { existsSync,readFileSync } from 'node:fs';
import { dirname,join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const packageRoot=join(dirname(fileURLToPath(import.meta.url)),'../../packages/billing');
const manifest=JSON.parse(readFileSync(join(packageRoot,'package.json'),'utf8'));

test('M04 billing workspace build emits declarations for every exported TypeScript entrypoint',()=>{
  for(const [entry,conditions] of Object.entries(manifest.exports)){
    assert.equal(typeof conditions.types,'string',`${entry} must define a declaration export`);
    const declaration=join(packageRoot,conditions.types);
    assert.ok(existsSync(declaration),`${entry} declaration file is missing at ${declaration}`);
  }
});
