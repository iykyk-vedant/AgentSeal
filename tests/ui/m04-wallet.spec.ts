import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const identity={userId:'f0cbfa33-a48b-4dbb-9bf1-724ea6c62e57',tenantId:'0d93c2e4-762c-448b-8819-a0ec78ec3b20',roles:['owner']};
const wallet={
  currency:'USD',unit:'cents',dataSource:'fixture',depositedCents:1000,consumedCents:155,lifetimeConsumedCents:155,reservedCents:0,
  customerLiabilityCents:845,earnedRevenueCents:155,availableCents:845,lowBalanceThresholdCents:100,dailyLimitCents:2000,
  estimate:{maxActiveMinutes:75,monitorReservedCents:25,auditReservedCents:8,shutdownReservedCents:2,reservedCents:35,activeRateCentsPerHour:20,auditAndShutdownCents:10},
  receipts:[
    {id:'deposit-1',type:'deposit',amountCents:1000,createdAt:'2026-12-03T10:00:00Z',network:'hedera-testnet',asset:'USDC',transactionId:'0.0.fixture-transaction'},
    {id:'usage-1',type:'usage',amountCents:155,createdAt:'2026-12-03T11:00:00Z',taskId:'task-fixture',outcome:'COMPLETED'},
  ],
};

async function signedIn(page:import('@playwright/test').Page,summary=wallet){
  await page.context().addCookies([{name:'agentseal_session',value:'fixture-session',url:'http://127.0.0.1:3100'}]);
  await page.route('**/api/session/me',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(identity)}));
  await page.route('**/api/wallet',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({wallet:summary})}));
}

test('M04 Wallet shows available, reserved, consumed, verified receipts and a fixture label',async({page})=>{
  await signedIn(page);
  await page.goto('/wallet');
  await expect(page.getByRole('heading',{name:'Wallet & Usage'})).toBeVisible();
  await expect(page.getByText('Fixture wallet data')).toBeVisible();
  await expect(page.getByRole('heading',{name:'Available credits'}).locator('..')).toContainText('$8.45');
  await expect(page.getByText('Reserved',{exact:true})).toBeVisible();
  await expect(page.getByText('Consumed (last 30 days)',{exact:true})).toBeVisible();
  await expect(page.getByText('0.0.fixture-transaction')).toBeVisible();
  await expect(page.getByRole('region',{name:'Wallet balance summary'}).getByText('$1.55',{exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'Wallet receipts'}).getByText('−$1.55',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Add funds'})).toBeEnabled();
  await page.getByRole('button',{name:'Add funds'}).click();
  await expect(page.getByRole('textbox',{name:'Mirror Node transaction ID'})).toBeVisible();
  await expect(page.getByText(/Only a successful receipt with the configured HTS token/i)).toBeVisible();
  await expect(page.getByText(/never sends a payment/i)).toBeVisible();
  await expect(page.getByRole('link',{name:/\$8\.45 available credits/i})).toBeVisible();
});

test('M04 Wallet shows low-balance warning and limits deposits to receipt verification',async({page})=>{
  const low={...wallet,dataSource:'live',availableCents:50,reservedCents:35,customerLiabilityCents:85};
  await signedIn(page,low);
  await page.goto('/wallet');
  await expect(page.locator('.alert-warning')).toContainText('Low balance');
  await expect(page.getByRole('button',{name:'Add funds'})).toBeEnabled();
  await page.getByRole('button',{name:'Add funds'}).click();
  await expect(page.getByRole('textbox',{name:'Mirror Node transaction ID'})).toBeVisible();
  await expect(page.getByText(/Only a successful receipt with the configured HTS token/i)).toBeVisible();
  await expect(page.getByText(/never sends a payment/i)).toBeVisible();
});

test('M04 Wallet is accessible and fits all six contracted viewport sizes',async({page},testInfo)=>{
  await signedIn(page);
  await page.goto('/wallet');
  await expect(page.getByRole('heading',{name:'Wallet & Usage'})).toBeVisible();
  const a11y=await new AxeBuilder({page}).analyze();
  expect(a11y.violations.filter(item=>['critical','serious'].includes(item.impact??'')).map(item=>item.id)).toEqual([]);
  for(const [width,height] of [[1440,900],[1280,800],[1024,768],[768,1024],[390,844],[320,640]]){
    await page.setViewportSize({width,height});
    const bounds=await page.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
    expect(bounds.scroll,`wallet overflow at ${width}px`).toBeLessThanOrEqual(bounds.client);
    await page.screenshot({path:testInfo.outputPath(`M04-wallet-${width}x${height}.png`),fullPage:true});
  }
});

test('M04 overview reads available credits from wallet data',async({page})=>{
  await signedIn(page);
  await page.route('**/api/overview',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({projects:[],wallet})}));
  await page.goto('/overview');
  const credits=page.locator('.metric-card').filter({hasText:'Available credits'});
  await expect(credits).toContainText('$8.45');
});
