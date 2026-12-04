import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const apiPackage=JSON.parse(await readFile(new URL('../../apps/api/package.json',import.meta.url),'utf8'));
test('M03 API dev, migration and fixture commands load the ignored local .env file',()=>{
  for(const name of ['dev','start','db:migrate','db:fixture']) assert.match(apiPackage.scripts[name],/--env-file-if-exists=\.env/,`${name} must load apps/api/.env without requiring committed secrets`);
});
