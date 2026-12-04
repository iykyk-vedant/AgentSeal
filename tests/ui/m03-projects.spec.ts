import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const identity={userId:'f0cbfa33-a48b-4dbb-9bf1-724ea6c62e57',tenantId:'0d93c2e4-762c-448b-8819-a0ec78ec3b20',roles:['owner']};

async function signedIn(page: import('@playwright/test').Page) {
  await page.context().addCookies([{name:'agentseal_session',value:'m03-test-session',url:'http://127.0.0.1:3100'},{name:'agentseal_tenant',value:identity.tenantId,url:'http://127.0.0.1:3100'}]);
  await page.route('**/api/session/me',(route)=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(identity)}));
}

test('M03 Projects lists API snapshots, creates a project, and gives working local CLI instructions',async({page},testInfo)=>{
  await signedIn(page);
  const projects=[{id:'a1000000-0000-4000-8000-000000000001',tenant_id:identity.tenantId,name:'Existing service',created_at:'2026-12-03T00:00:00.000Z',latest_snapshot_id:'b1000000-0000-4000-8000-000000000001',latest_snapshot_digest:'a'.repeat(64),last_sync_at:'2026-12-03T00:00:00.000Z'}];
  await page.route('**/api/projects',async(route)=>{
    if(route.request().method()==='GET') return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({projects})});
    if(route.request().method()==='POST') return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify({project:{id:'a2000000-0000-4000-8000-000000000002',name:'New local project',tenant_id:identity.tenantId,created_at:'2026-12-03T00:00:00.000Z'}})});
    return route.fallback();
  });
  await page.goto('/projects');
  await expect(page.getByRole('heading',{name:'Projects',exact:true})).toBeVisible();
  await expect(page.getByRole('row',{name:/Existing service/})).toContainText('aaaaaaaa');
  await expect(page.getByRole('button',{name:'Create project'})).toBeVisible();
  for(const [width,height] of [[1440,900],[1280,800],[1024,768],[768,1024],[390,844],[320,640]]){
    await page.setViewportSize({width,height});
    if(width<768) await expect.poll(()=>page.locator('.sidebar').evaluate((node)=>node.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
    const widths=await page.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
    const geometry=await page.evaluate(()=>Object.fromEntries(['.content-frame','.main-content','.projects-table-panel','.projects-table-scroll','.projects-table'].map((selector)=>{const node=document.querySelector<HTMLElement>(selector);return [selector,node?{client:node.clientWidth,scroll:node.scrollWidth,rect:node.getBoundingClientRect().toJSON()}:null];})));
    expect(widths.scroll,`Projects overflow at ${width}px: ${JSON.stringify(geometry)}`).toBeLessThanOrEqual(widths.client);
    await page.screenshot({path:testInfo.outputPath(`M03-projects-${width}x${height}.png`),fullPage:true});
  }
  const axe=await new AxeBuilder({page}).analyze();
  expect(axe.violations.filter((item)=>['critical','serious'].includes(item.impact??'')).map((item)=>item.id)).toEqual([]);
  await page.getByRole('button',{name:'Create project'}).click();
  await page.getByLabel('Project name').fill('New local project');
  await page.getByRole('button',{name:'Save project'}).click();
  await expect(page.getByRole('heading',{name:'Connect this local project'})).toBeVisible();
  await expect(page.getByText(/agentseal connect --project a2000000/)).toBeVisible();
  await expect(page.getByText(/agentseal push/)).toBeVisible();
  await expect(page.getByText(/Your original files stay on this device/)).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('M03-project-connect-instructions.png'),fullPage:true});
});
