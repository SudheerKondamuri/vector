import { chromium } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const taskId = process.argv[2];
if (!taskId) throw new Error('Pass the real local demonstration task ID.');
const root = fileURLToPath(new URL('./', import.meta.url));
const origin = 'http://127.0.0.1:3000';
const credentials = JSON.parse(await readFile('.vector/cli-demo-1792000709025-4718ad/sponsor-register-request.json','utf8'));
const browser = await chromium.launch({headless:true});
const context = await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
const page = await context.newPage();
const observations=[];const errors=[];
page.on('pageerror',error=>errors.push(error.message));
page.setDefaultTimeout(15000);
async function capture(name,audit=false){
  await page.screenshot({path:`${root}${name}.png`,fullPage:true});
  const metrics = await page.evaluate(()=>({viewport:`${innerWidth}x${innerHeight}`,horizontalOverflow:document.documentElement.scrollWidth>innerWidth,reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,activeAnimations:document.getAnimations().filter(item=>item.playState==='running').length}));
  let accessibility;
  if(audit){await page.addScriptTag({path:'node_modules/axe-core/axe.min.js'});accessibility=await page.evaluate(async()=>(await window.axe.run({runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})).violations.map(item=>({id:item.id,nodes:item.nodes.map(node=>({target:node.target,reason:node.failureSummary}))})));}
  observations.push({name,...metrics,...(accessibility?{accessibility}:{})});
  await writeFile(`${root}task-observations.json`,JSON.stringify({taskId,observations,errors},null,2));
  console.log(name,JSON.stringify({overflow:metrics.horizontalOverflow,violations:accessibility?.length}));
}
try{
  await page.goto(`${origin}/workspace?task=${taskId}`);
  await page.getByLabel('Email address').fill(credentials.email);
  await page.getByLabel('Password',{exact:true}).fill(credentials.password);
  await page.getByRole('button',{name:'Sign in',exact:true}).last().click();
  await page.getByRole('heading',{name:'The committed brief'}).waitFor();
  const detail=await (await context.request.get(`${origin}/api/vector/tasks/${taskId}`)).json();
  observations.push({name:'real-task-state',status:detail.task.status,chainStatus:detail.task.chain?.status,submission:!!detail.task.submission,evidenceRoot:!!detail.task.submission?.evidenceRoot});
  await capture('task-overview-desktop',true);
  await page.setViewportSize({width:390,height:844});await capture('task-overview-mobile',true);
  await mkdir('.vector/ui-downloads',{recursive:true});
  const manifestDownload=page.waitForEvent('download');
  await page.getByRole('button',{name:'Export manifest',exact:true}).click();
  const manifest=await manifestDownload;await manifest.saveAs(`.vector/ui-downloads/${manifest.suggestedFilename()}`);
  observations.push({name:'manifest-download',bytes:(await readFile(`.vector/ui-downloads/${manifest.suggestedFilename()}`)).length});
  const tabs=page.getByRole('navigation',{name:'Task sections'});
  for(const tab of ['evidence','review','settlement','history']){
    await tabs.getByRole('link',{name:new RegExp(`^${tab}`,'i')}).click();
    await page.waitForURL(`**tab=${tab}`);
    await page.locator('main h2').first().waitFor();
    await capture(`task-${tab}-mobile`,true);
    await page.setViewportSize({width:1440,height:900});await capture(`task-${tab}-desktop`);
    await page.setViewportSize({width:390,height:844});
  }
  await page.goto(`${origin}/workspace?create=task`);
  await page.getByRole('heading',{name:'Define the task.'}).waitFor();
  const title=page.getByLabel('Task title',{exact:true});
  await title.fill('Unfinished local review brief — no task will be created');
  await page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('link',{name:'Settings',exact:true}).click();
  await page.getByRole('heading',{name:'Workspace settings.'}).waitFor();
  await page.goto(`${origin}/workspace?create=task`);
  await page.getByRole('heading',{name:'Define the task.'}).waitFor();
  if(await page.getByLabel('Task title',{exact:true}).inputValue()!=='Unfinished local review brief — no task will be created')throw new Error('Unfinished brief was not restored');
  await capture('task-draft-restored-mobile');
  await page.getByRole('button',{name:'Clear saved brief'}).click();
}finally{await writeFile(`${root}task-observations.json`,JSON.stringify({taskId,observations,errors},null,2));await browser.close();}
