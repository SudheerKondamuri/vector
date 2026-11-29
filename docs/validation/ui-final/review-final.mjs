import { chromium } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('./',import.meta.url));
const taskId='a84bfaa9-00da-4376-ae5f-9f10e7d5a124';
const origin='http://127.0.0.1:3000';
const credentials=JSON.parse(await readFile('.vector/cli-demo-1792000709025-4718ad/sponsor-register-request.json','utf8'));
const browser=await chromium.launch();
const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
const page=await context.newPage();
const errors=[];page.on('pageerror',error=>errors.push(error.message));
try{
 const login=await context.request.post(`${origin}/api/pilot/auth/login`,{headers:{origin},data:{email:credentials.email,password:credentials.password}});
 if(!login.ok())throw new Error(`Local sign-in failed: ${login.status()}`);
 await page.goto(`${origin}/workspace?task=${taskId}&tab=settlement`);
 await page.getByRole('heading',{name:'Settlement distribution'}).waitFor({timeout:60000});
 const panel=page.locator('section').filter({has:page.getByRole('heading',{name:'Settlement distribution'})});
 const distribution=await panel.innerText();
 await page.screenshot({path:`${root}task-final-desktop.png`,fullPage:true});
 await panel.screenshot({path:`${root}payouts-desktop.png`});
 await page.setViewportSize({width:390,height:844});
 await page.screenshot({path:`${root}task-final-mobile.png`,fullPage:true});
 await panel.screenshot({path:`${root}payouts-mobile.png`});
 await page.addScriptTag({path:'node_modules/axe-core/axe.min.js'});
 const accessibility=await page.evaluate(async()=>(await window.axe.run({runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})).violations.map(item=>({id:item.id,nodes:item.nodes.map(node=>({target:node.target,reason:node.failureSummary}))})));
 const metrics=await page.evaluate(()=>({viewport:`${innerWidth}x${innerHeight}`,horizontalOverflow:document.documentElement.scrollWidth>innerWidth,policyBanner:[...document.querySelectorAll('[role=status]')].map(el=>el.textContent).find(text=>text.includes('Accelerated local demonstration'))}));
 await writeFile(`${root}final-observations.json`,JSON.stringify({taskId,distribution,accessibility,...metrics,errors},null,2));
 console.log(JSON.stringify({finalDistributionVisible:true,violations:accessibility.length,overflow:metrics.horizontalOverflow,errors}));
}finally{await browser.close();}
