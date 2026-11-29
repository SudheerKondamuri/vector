import { chromium } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('./', import.meta.url));
const origin = 'http://127.0.0.1:3000';
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
const page = await context.newPage();
const observations = [];
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(15000);
async function capture(name, { audit = false, fullPage = true } = {}) {
  await page.screenshot({ path: `${root}${name}.png`, fullPage });
  const metrics = await page.evaluate(() => ({
    viewport: `${innerWidth}x${innerHeight}`, scrollWidth: document.documentElement.scrollWidth,
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    activeAnimations: document.getAnimations().filter(item => item.playState === 'running').length,
    undersizedControls: [...document.querySelectorAll('button,a,input,select,summary')].filter(el => {
      const box = el.getBoundingClientRect(); return box.width && box.height && (box.width < 24 || box.height < 24);
    }).map(el => ({ text: el.textContent?.trim().slice(0,70), width: Math.round(el.getBoundingClientRect().width), height: Math.round(el.getBoundingClientRect().height) }))
  }));
  let accessibility;
  if (audit) {
    await page.addScriptTag({ path: 'node_modules/axe-core/axe.min.js' });
    accessibility = await page.evaluate(async () => (await window.axe.run({runOnly:{type:'tag', values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})).violations.map(item => ({ id:item.id, nodes:item.nodes.map(node=>({target:node.target,reason:node.failureSummary})) })));
  }
  observations.push({ name, url: page.url().replace(/([?&](invite|verify|reset)=)[^&]+/g, '$1[redacted]'), ...metrics, ...(accessibility ? {accessibility} : {}) });
  await writeFile(`${root}observations.json`, JSON.stringify({ observations, errors }, null, 2));
  console.log(name, JSON.stringify({ overflow: metrics.horizontalOverflow, violations: accessibility?.length }));
}
try {
  await page.goto(origin);
  await capture('home-desktop', {audit:true});
  await page.getByRole('link', {name:/SETTLEMENT/}).click();
  await page.getByRole('heading',{name:'Welcome back.'}).waitFor();
  if (!page.url().includes('view=escrows')) throw new Error('Settlement tile did not retain Escrows destination');
  await page.getByLabel('Email address').focus();
  await page.keyboard.press('Tab');
  const focus = await page.evaluate(() => ({text:document.activeElement.textContent,outline:getComputedStyle(document.activeElement).outlineStyle}));
  observations.push({name:'keyboard-focus', ...focus});
  await capture('auth-desktop',{audit:true});
  await page.getByRole('button',{name:'Accept invitation',exact:true}).click();
  await page.getByRole('link',{name:/^Open local inbox/}).waitFor();
  const inbox = await page.getByRole('link',{name:/^Open local inbox/}).getAttribute('href');
  const inboxResponse = await context.request.get(inbox);
  observations.push({name:'local-inbox',url:inbox,status:inboxResponse.status()});
  await capture('invitation-desktop');
  await page.getByRole('button',{name:'Back to sign in'}).click();
  await page.getByRole('button',{name:'Forgot your password?'}).click();
  await page.getByRole('link',{name:/^Open local inbox/}).waitFor();
  await capture('recovery-desktop');
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await capture('home-mobile',{audit:true});
  await page.getByRole('link',{name:'Open workspace',exact:true}).first().click();
  await page.getByRole('heading',{name:'Welcome back.'}).waitFor();
  await capture('auth-mobile',{audit:true});
  const access = await readFile('.vector/local-access.txt','utf8');
  await page.getByLabel('Email address').fill(access.match(/^Email: (.+)$/m)[1]);
  await page.getByLabel('Password',{exact:true}).fill(access.match(/^Password: (.+)$/m)[1]);
  await page.getByRole('button',{name:'Sign in',exact:true}).last().click();
  await page.getByRole('heading',{name:/Good work starts here/}).waitFor();
  await capture('workspace-mobile',{audit:true});
  const nav = page.getByRole('navigation',{name:'Workspace navigation'});
  await nav.getByRole('link',{name:'Tasks',exact:true}).click();
  await page.getByRole('heading',{name:'Your tasks.'}).waitFor();
  await capture('tasks-mobile');
  await nav.getByRole('link',{name:'Escrows',exact:true}).click();
  await page.getByRole('heading',{name:'Task escrows.'}).waitFor();
  await capture('escrows-mobile');
  await nav.getByRole('link',{name:'Evidence',exact:true}).click();
  await page.getByRole('heading',{name:'Evidence library.'}).waitFor();
  await capture('evidence-mobile');
  await page.setViewportSize({width:1440,height:900});
  await nav.getByRole('link',{name:'Settings',exact:true}).click();
  await page.getByRole('heading',{name:'Workspace settings.'}).waitFor();
  await capture('settings-desktop',{audit:true});
  await page.setViewportSize({width:390,height:844});
  await capture('settings-mobile',{audit:true});
  await page.route('**/api/pilot/auth/api-tokens', route => route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Local rendered review: credential service temporarily unavailable.'})}));
  await page.reload();
  await page.getByRole('button',{name:'Retry loading credentials'}).waitFor();
  await capture('settings-partial-mobile');
  await page.unroute('**/api/pilot/auth/api-tokens');
  await page.getByRole('button',{name:'Retry loading credentials'}).click();
  await page.getByRole('button',{name:'Retry loading credentials'}).waitFor({state:'hidden'});
  await capture('settings-recovered-mobile');
  await page.route('**/api/vector/bootstrap', async route => { await new Promise(resolve=>setTimeout(resolve,1800)); await route.continue(); });
  await page.goto(`${origin}/workspace`,{waitUntil:'domcontentloaded'});
  await page.getByRole('main',{name:'Loading workspace'}).waitFor();
  await capture('loading-mobile');
  await page.getByRole('heading',{name:/Good work starts here/}).waitFor();
  await page.unroute('**/api/vector/bootstrap');
  await page.goto(`${origin}/workspace?task=00000000-0000-0000-0000-000000000000`);
  await page.getByRole('button',{name:'Retry',exact:true}).waitFor();
  await capture('task-access-error-mobile');
  await page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('link',{name:'Overview',exact:true}).click();
  await page.setViewportSize({width:1440,height:900});
  await page.getByRole('heading',{name:/Good work starts here/}).waitFor();
  await capture('workspace-desktop',{audit:true});
} finally {
  await writeFile(`${root}observations.json`,JSON.stringify({observations,errors},null,2));
  await browser.close();
}
