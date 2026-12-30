const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const ts = (process.env.VERA_TYPESCRIPT_PATH ? require(process.env.VERA_TYPESCRIPT_PATH) : require('typescript'));
const {reportPath, writeReport} = require('./temp');
const root = path.resolve(process.argv[2] || path.join(__dirname, '../..'));
const output = reportPath('vera-prompt-verification.json', process.argv[3]);
const base = path.join(root, 'entry/src/main/ets/vera');
const requests = [], responses = [], cache = new Map(), checks = [];
const checkFilter = process.env.VERA_CHECK_FILTER ? new RegExp(process.env.VERA_CHECK_FILTER) : null;
let transportFactory = null;
const http = {RequestMethod:{POST:'POST'}, createHttp(){
  if(transportFactory)return transportFactory();
  let callback;
  return {on(event, fn){if(event==='dataReceive')callback=fn},off(){},destroy(){},
    async requestInStream(url,options){
      requests.push(JSON.parse(options.extraData));
      assert(responses.length, 'Missing deterministic HTTP response');
      const response=responses.shift(); const content=typeof response==='string'?response:response.content; const finish=typeof response==='string'?'stop':response.finish;
      const delta=typeof response==='object'&&response.toolCalls ? {tool_calls:response.toolCalls} : {content};
      const data='data: '+JSON.stringify({choices:[{delta,finish_reason:typeof response==='object'&&response.toolCalls?'tool_calls':finish}],usage:typeof response==='object'&&response.usage?response.usage:{prompt_tokens:1,completion_tokens:1}})+'\n\ndata: [DONE]\n\n';
      const bytes=Buffer.from(data); callback(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length));
      return 200;
    }
  };
}};
function load(file){
  file=path.resolve(file); if(cache.has(file))return cache.get(file).exports;
  let source=fs.readFileSync(file,'utf8');
  const mod={exports:{}}; cache.set(file,mod);
  const compiled=ts.transpileModule(source,{fileName:file.replace(/\.ets$/,'.ts'),compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true},reportDiagnostics:true});
  assert.equal((compiled.diagnostics||[]).filter(x=>x.category===ts.DiagnosticCategory.Error).length,0,file+' TypeScript syntax');
  const requireLocal=name=>{
    if(name==='@kit.NetworkKit')return {http};
    if(name==='@ohos.net.http')return http;
    if(name==='@kit.ArkTS')return {util:{TextEncoder:class{encodeInto(text){return new TextEncoder().encode(text);}},TextDecoder:{create:()=>({decodeToString:bytes=>new TextDecoder().decode(bytes)})}}};
    if(name==='@kit.CryptoArchitectureKit')return {cryptoFramework:{createMd(algorithm){
      assert.equal(algorithm,'SHA256');const hash=crypto.createHash('sha256');
      return {updateSync({data}){hash.update(data);},digestSync(){return {data:hash.digest()};}};
    }}};
    if(name==='liblocaljev.so')return {default:{status:async()=>JSON.stringify({ready:false,reason:'host-fixture'})}};
    if(name.startsWith('@kit.')||name==='libllama.so')return {};
    if(name.startsWith('.'))return load(path.join(path.dirname(file),name+'.ets'));
    throw Error('Unexpected dependency '+name);
  };
  new Function('require','module','exports',compiled.outputText)(requireLocal,mod,mod.exports);
  return mod.exports;
}
function read(rel){return fs.readFileSync(path.join(root,rel),'utf8').replace(/\r\n/g, '\n')}
function run(name,fn){if(checkFilter&&!checkFilter.test(name))return;try{const observed=fn();checks.push({name,status:'PASS',observed});return observed}catch(e){checks.push({name,status:'FAIL',observed:e.message});}}
async function runAsync(name,fn){if(checkFilter&&!checkFilter.test(name))return;let timer;try{const observed=await Promise.race([Promise.resolve().then(fn),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Check did not settle')),5000);})]);checks.push({name,status:'PASS',observed});}catch(e){checks.push({name,status:'FAIL',observed:e.message});}finally{clearTimeout(timer);}}
const skill=read('entry/src/main/resources/rawfile/vera-skill.txt');
const widget=read('entry/src/main/resources/rawfile/vera-widget.txt');
const compiler=load(path.join(base,'VeraCompiler.ets'));
const runtime=load(path.join(base,'VeraInterpreter.ets'));
const ui=load(path.join(base,'VeraUi.ets'));
const catalog=load(path.join(base,'VeraUiCatalog.ets'));
const selection=load(path.join(base,'VeraUiSelect.ets'));
const example=skill.slice(skill.indexOf('\n@jsonable', skill.lastIndexOf('\nExample'))+1).trim();
let machine,host,state,tree;
function render(current){host.effectsAllowed=false;const result=ui.decodeVeraUi(machine.execute('view',[current]));return result;}
function countNodes(nodes){return nodes.reduce((sum,n)=>sum+1+countNodes(n.children),0)}
run('Prompt template assembly: full, selected, widget',()=>{
  for(const [name,note,selected] of [['full','',null],['selected',selection.UI_TOOL_NOTE,new Set(['NumberField'])],['widget','',null]]){
    let text=skill.replace('{{UI_CATALOG}}',catalog.describeCatalogForPrompt(selected)).replace('{{UI_TOOL_NOTE}}\n',note)+(name==='widget'?widget:'');
    assert(!/\{\{UI_/.test(text),'Unresolved placeholder in '+name);
    assert(text.includes('ui.AppTheme'),'Root theme absent');
  }
  return {templateCharacters:skill.length,widgetCharacters:widget.length,modes:3};
});
run('Compile the complete prompt example',()=>{
  const compiled=compiler.compileVeraSource(example);
  host=new ui.UiHostEnvironment();machine=new runtime.VirtualMachine(runtime.deserializeVbc2(compiled.vbc2),host);
  state=machine.execute('init');return {bytecodeBytes:compiled.vbc2.length};
});
run('Render initial state through real VM and UI decoder',()=>{
  const snapshot=JSON.stringify(runtime.encodeRuntimeValue(state));tree=render(state);
  assert.equal(tree[0].kind,'apptheme');assert(countNodes(tree)<=80);
  assert.equal(JSON.stringify(runtime.encodeRuntimeValue(state)),snapshot);
  return {root:tree[0].kind,nodes:countNodes(tree),pendingEffects:host.pendingEffects.length};
});
run('Edit input and add entry without mutating earlier state',()=>{
  const before=JSON.stringify(runtime.encodeRuntimeValue(state));
  host.effectsAllowed=true;
  let adjusted=machine.execute('setSize',[state,new runtime.VeraNumberValue(30)]);
  let added=machine.execute('add',[adjusted,new runtime.VeraNumberValue(0)]);
  assert.equal(JSON.stringify(runtime.encodeRuntimeValue(state)),before,'Add handler mutated an earlier state');
  const raw=runtime.encodeRuntimeValue(added); assert(raw);
  assert.equal(added.fields.get('log').elements.length,1);
  const first=JSON.stringify(runtime.encodeRuntimeValue(added));
  let addedAgain=machine.execute('add',[added,new runtime.VeraNumberValue(0)]);
  assert.equal(JSON.stringify(runtime.encodeRuntimeValue(added)),first,'Second add mutated prior state');
  assert.equal(addedAgain.fields.get('log').elements.length,2);
  state=addedAgain;return {entries:2};
});
run('Persist, restore and render populated state',()=>{
  const encoded=JSON.parse(JSON.stringify(runtime.encodeRuntimeValue(state)));
  const restored=runtime.decodeRuntimeValue(encoded);
  const first=render(restored), second=render(restored);
  assert.deepEqual(first,second);assert(countNodes(first)<=80);
  return {root:first[0].kind,nodes:countNodes(first)};
});
run('Intent callback classification through compile, dispatch and render',()=>{
  const test=skill.match(/let failed: boolean = [^\n]+/);assert(test,'Intent result classification example missing');
  const source='import * as ui from "std/ui"\nimport * as strings from "std/strings"\n@jsonable class AppState { answer: string; failed: boolean; }\nfunction init(): AppState { return {answer: "Pending", failed: false}; }\nfunction onAnswer(state: AppState, value: string): AppState { '+test[0]+' return {answer: value, failed: failed}; }\nfunction view(state: AppState): ui.View { return ui.AppTheme("clean", "", [ui.Text("body", state.answer), ui.Text("caption", ui.booleanToString(state.failed))]); }';
  const h=new ui.UiHostEnvironment();const m=new runtime.VirtualMachine(runtime.deserializeVbc2(compiler.compileVeraSource(source).vbc2),h);
  const cases=[['ok',false],['{"accepted":true}',false],['declined by the person',true],['declined code=1',true],['error 5: unavailable',true]];
  for(const [answer,expected] of cases){let st=m.execute('onAnswer',[m.execute('init'),new runtime.VeraStringValue(answer)]);const nodes=ui.decodeVeraUi(m.execute('view',[st]));assert.equal(nodes[0].children[0].text,answer);assert.equal(nodes[0].children[1].text,String(expected));}
  return {cases:cases.length,rawAnswersPreserved:true};
});
run('Widget money guidance formats cents, rounding and negative amounts',()=>{
  // The widget prompt now tells the model to keep money as a number and let
  // ui.formatNumber / ui.NumberText write it, and to read typed amounts with
  // strings.toNumber. This runs exactly that path.
  assert(widget.includes('ui.formatNumber(amount, 2)')&&widget.includes('strings.toNumber(value, 0)'),'Money guidance missing');
  const source='import * as ui from "std/ui"\nimport * as math from "std/math"\nimport * as strings from "std/strings"\n@jsonable class AppState { typed: string; }\nfunction init(): AppState { return {typed: ""}; }\nfunction set(state: AppState, value: string): AppState { return {typed: value}; }\nfunction view(state: AppState): ui.View { let amount: number = strings.toNumber(state.typed, 0); let tip: number = math.round(amount * 0.12 * 100) / 100; return ui.AppTheme("technical", "", [ui.Text("body", "$" + ui.formatNumber(amount, 2)), ui.Text("body", ui.formatNumber(tip, 2))]); }';
  const h=new ui.UiHostEnvironment();const m=new runtime.VirtualMachine(runtime.deserializeVbc2(compiler.compileVeraSource(source).vbc2),h);
  const cases=[['','$0.00','0.00'],['187.40','$187.40','22.49'],['187,40','$187.40','22.49'],['-0.01','$-0.01','0.00'],['-1.05','$-1.05','-0.13'],['21474836.47','$21474836.47','2576980.38'],['abc','$0.00','0.00']];
  for(const [input,amount,tip] of cases){let st=m.execute('set',[m.execute('init'),new runtime.VeraStringValue(input)]);const nodes=ui.decodeVeraUi(m.execute('view',[st]));assert.equal(nodes[0].children[0].text,amount,'Amount for '+input);assert.equal(nodes[0].children[1].text,tip,'Tip for '+input);}
  return {cases:cases.length};
});
run('String escapes: \\uXXXX and \\u{...} as in TypeScript, malformed ones left as text',()=>{
  // The model wrote " · " for a middle dot; the backslash used to be
  // dropped and the egg timer read "Soft boiled u00b7 360 min".
  const literals=['"a \\u00b7 b"','"\\u{1F95A}"','"\\u00E9t\\u00e9"','"\\u12"','"\\u{}x"','"\\uZZZZ"','"tab\\tq\\"\\\\"','"\\u0041\\u0042"'];
  const want=['a · b','\u{1F95A}','été','u12','u{}x','uZZZZ','tab\tq"\\','AB'];
  const source='@jsonable class AppState { n: number; }\nfunction init(): AppState { return {n: 0}; }\nfunction view(state: AppState): ui.View { return ui.AppTheme("clean", "", ['+literals.map(l=>'ui.Text("body", '+l+')').join(', ')+']); }';
  const h=new ui.UiHostEnvironment();const m=new runtime.VirtualMachine(runtime.deserializeVbc2(compiler.compileVeraSource(source).vbc2),h);
  const texts=ui.decodeVeraUi(m.execute('view',[m.execute('init')]))[0].children.map(n=>n.text);
  assert.deepEqual(texts,want);
  return {texts};
});
run('String case: s.toUpperCase(), s.toLowerCase() and the strings functions',()=>{
  // egg-3 wrote label.toUpperCase() and lost a repair round to E2033.
  const source='@jsonable class AppState { label: string; }\nfunction init(): AppState { return {label: "Soft Été"}; }\nfunction view(state: AppState): ui.View { let words: string[] = ["a", "b"]; return ui.AppTheme("clean", "", [ui.Text("body", state.label.toUpperCase() + " BOILED"), ui.Text("body", state.label.toLowerCase()), ui.Text("body", strings.toUpperCase("x") + strings.toLowerCase("Y")), ui.Text("body", ("ab" + "c").toUpperCase())]); }';
  const h=new ui.UiHostEnvironment();const m=new runtime.VirtualMachine(runtime.deserializeVbc2(compiler.compileVeraSource(source).vbc2),h);
  const texts=ui.decodeVeraUi(m.execute('view',[m.execute('init')]))[0].children.map(n=>n.text);
  assert.deepEqual(texts,['SOFT ÉTÉ BOILED','soft été','Xy','ABC']);
  let message='';try{compiler.compileVeraSource('@jsonable class AppState { n: number; }\nfunction init(): AppState { return {n: 1}; }\nfunction view(state: AppState): ui.View { return ui.Text("body", state.n.toUpperCase()); }')}catch(e){message=e.message}
  assert(/E2033/.test(message),'A number has no toUpperCase');
  assert(skill.includes('strings.toUpperCase(s), strings.toLowerCase(s)'));
  return {texts};
});
run('Parser recovery: every syntax error in one compile, without cascades',()=>{
  // egg-2 had four ternaries in one view expression; the parser used to stop at
  // the first, and each edit repair then uncovered the next.
  const head='@jsonable class AppState { n: number; done: boolean; }\nfunction init(): AppState { return {n: 0, done: false}; }\n';
  function errors(src){try{compiler.compileVeraSource(src);return []}catch(e){assert(e instanceof compiler.CompileError);return e.diagnostics.map(d=>d.span.start.line+':'+d.span.start.column+' '+d.message)}}
  const view=head+'function view(state: AppState): ui.View {\n  return ui.AppTheme("clean", "", [\n    ui.Text("body", state.done ? "a" : "b"),\n    ui.Row("compact", [ui.Badge(state.done ? "success" : "default", "x", "check")]),\n    ui.Text("body", "Your " + (state.n === 0 ? "soft" : "hard") + " egg"),\n    ui.Text("body", "fine")\n  ]);\n}';
  assert.deepEqual(errors(view),['5:32 expected ), found ?','6:44 expected ), found ?','7:46 expected ), found ?']);
  const statements=head+'function f(state: AppState): AppState {\n  let from: number = 1;\n  let ok: number = 2;\n  let y: number = state.n ? 1 : 2;\n  return {n: state.done ? 1 : 2, done: false};\n}\nfunction view(state: AppState): ui.View { return ui.Text("body", "a"); }';
  assert.deepEqual(errors(statements),['4:7 expected name, found from','6:27 expected expression','7:25 expected }, found ?']);
  const brace=head+'function f(state: AppState): AppState {\n  if (state.done) {\n    return state;\n\nfunction view(state: AppState): ui.View { return ui.Text("body", "a"); }';
  assert.deepEqual(errors(brace),['7:1 expected }, found function']);
  assert.deepEqual(errors(head+'function view(state: AppState): ui.View { return ui.Text("body", "a"); }'),[]);
  return {view:errors(view),statements:errors(statements),brace:errors(brace)};
});
(async()=>{
  const codegen=load(path.join(base,'harness/CodeGenHarness.ets'));
  const {ToolLoopResult,ToolLoopObserver}=load(path.join(base,'harness/ToolContract.ets'));
  const chat=load(path.join(base,'VeraChat.ets'));
  const chatHarnessMod=load(path.join(base,'harness/ChatHarness.ets'));
  const widgetProposalMod=load(path.join(base,'harness/tools/ProposeWidgetTool.ets'));
  const proposalStub=()=>new widgetProposalMod.ProposeWidgetTool(()=>{const out=new widgetProposalMod.WidgetProposalOutcome();out.accepted=false;out.result='Proposal rejected.';return out});
  const repairMod=load(path.join(base,'VeraRepair.ets'));
  const {settings}=load(path.join(base,'SettingsStore.ets'));
  const {OperationController,throwIfCancelled,cancellationError}=load(path.join(base,'OperationCancellation.ets'));
  const {ModelGateway,ModelSettings}=load(path.join(base,'harness/model/ModelGateway.ets'));
  const {ModelInvocation}=load(path.join(base,'harness/model/Inference.ets'));
  const pricingMod=load(path.join(base,'harness/model/Pricing.ets'));
  const telemetryMod=load(path.join(base,'RunTelemetry.ets'));
  const {CodeGenHarness}=load(path.join(base,'harness/CodeGenHarness.ets'));
  const {InferencePrompt,InferenceOptions,InferenceSuffix}=load(path.join(base,'harness/model/Inference.ets'));
  const {extractVeraSource}=load(path.join(base,'codewriter/pipelines/SourceText.ets'));
  settings.getApiKey=()=> 'host-test-key';settings.hasApiKey=()=>true;
  settings.getModel=()=> 'test-model';settings.getCloudModel=()=> 'test-model';
  settings.getBaseUrl=()=> 'https://host-test.invalid';settings.isDeepSeek=()=>true;settings.cloudIsDeepSeek=()=>true;
  settings.getReasoningEffort=()=> 'low';settings.hasExaKey=()=>false;
  settings.useLocalModel=()=>false;
  const newGateway=()=>new ModelGateway(new ModelSettings(settings));
  const {WidgetBuildContext}=load(path.join(base,'VeraWidgetContext.ets'));
  const buildWidget=(systemPrompt,description,personRequestOrStatus,baseSource='',legacyStatus=()=>{},onPreview=()=>{},cancellation)=>{
    const ctx=typeof description==='string'?Object.assign(new WidgetBuildContext(),{brief:description,currentRequest:description}):description;
    if(typeof description==='string'&&baseSource.length>0)ctx.source=baseSource;
    if(typeof personRequestOrStatus==='string'&&personRequestOrStatus.length>0)ctx.currentRequest=personRequestOrStatus;
    const input={gateway:newGateway(),systemPrompt,context:ctx,cancellation,cancelled:()=>false,
      onStatus:typeof personRequestOrStatus==='function'?personRequestOrStatus:legacyStatus,onPreview,ask:null};
    return chat.generateChatWidget(input);
  };
  function conversationInvocation(fields){
    const inv=new ModelInvocation();
    inv.purpose='gen';inv.model=fields.model||'test-model';inv.location=fields.onPhone?'local':'cloud';inv.outcome='ok';
    if(fields.inputTokens!==undefined)inv.usage.inputTokens=fields.inputTokens;
    if(fields.outputTokens!==undefined)inv.usage.outputTokens=fields.outputTokens;
    if(fields.cacheHitTokens!==undefined)inv.usage.cachedTokens=fields.cacheHitTokens;
    const prefill=fields.prefillMs||0,think=fields.thinkMs||0;
    inv.timings.sentAt=1000;inv.timings.firstByteAt=1000+prefill;inv.timings.firstContentAt=1000+prefill+think;inv.timings.endAt=inv.timings.firstContentAt;
    return inv;
  }
  function conversationResult(fields){
    const r=new ToolLoopResult();
    if(fields.text!==undefined)r.finalAnswer=fields.text;
    if(fields.finishReason!==undefined)r.finishReason=fields.finishReason;
    if(fields.toolRounds!==undefined)r.toolRounds=fields.toolRounds;
    const inv=conversationInvocation(fields);
    r.usage.merge(inv.usage);r.firstTimings.copyFrom(inv.timings);
    return r;
  }
  const deep={deepseek:{
    stop(){},
    run(request,onToken,onProgress,onInvocation,cancellation){return new CodeGenHarness(newGateway(),true).run(request,onToken,undefined,cancellation)},
  }};
  function assertUniform(sent=requests){
    assert(sent.length>0,'No generation request');
    for(const body of sent){
      assert.equal(body.thinking.type,'enabled','Reasoning must be enabled');
      assert.equal(body.max_tokens,32768,'Uniform output-token limit');
      assert.equal(body.temperature,0.2,'Generation temperature preserved');
    }
  }
  function reset(){requests.length=0;responses.length=0;}
  async function promptly(promise){
    let timer;
    try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Workflow did not settle')),1000);})]);}
    finally{clearTimeout(timer);}
  }
  async function until(predicate){
    const deadline=Date.now()+1000;
    while(!predicate()){assert(Date.now()<deadline,'Workflow did not start');await new Promise(resolve=>setImmediate(resolve));}
  }
  async function patched(changes,fn){
    const originals=changes.map(([object,key])=>Object.getOwnPropertyDescriptor(object,key));
    changes.forEach(([object,key,value])=>{object[key]=value;});
    try{return await fn();}finally{changes.forEach(([object,key],i)=>{if(originals[i])Object.defineProperty(object,key,originals[i]);else delete object[key];});}
  }
  function transport(){
    let callback,queued,resolve;
    const pending=new Promise(done=>{resolve=done;});
    return {destroyed:0,detached:0,body:null,on(_event,fn){callback=queued=fn;},off(){this.detached++;callback=null;},destroy(){this.destroyed++;resolve(200);},
      requestInStream(_url,options){this.body=JSON.parse(options.extraData);requests.push(this.body);return pending;},
      emit(content,late=false){const bytes=Buffer.from('data: '+JSON.stringify({choices:[{delta:{content},finish_reason:'stop'}],usage:{prompt_tokens:9,completion_tokens:4,prompt_cache_hit_tokens:3}})+'\n\ndata: [DONE]\n\n');const fn=late?queued:callback;assert(fn,'Stream callback missing');fn(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length));},
      finish(){resolve(200);}};
  }
  function method(src,name){
    const start=src.search(new RegExp('^  (?:private )?(?:async )?'+name+'(?:<[^>]*>)?\\(','m'));assert(start>=0,'Method '+name);
    const scanner=ts.createScanner(ts.ScriptTarget.Latest,true,ts.LanguageVariant.Standard,src.slice(start));
    let depth=0,opened=false;
    while(scanner.scan()!==ts.SyntaxKind.EndOfFileToken){
      if(scanner.getToken()===ts.SyntaxKind.OpenBraceToken){opened=true;depth++;}
      if(scanner.getToken()===ts.SyntaxKind.CloseBraceToken&&--depth===0&&opened)return src.slice(start,start+scanner.getTextPos());
    }
    throw Error('Unclosed method '+name);
  }
  // The route and the trace are swapped per check: tpl.build answers buildScreen, traces collects trace().
  const tpl={build:async()=>{throw Error('No template build set')}},traces=[],runLogs=[];
  const route=load(path.join(base,'agent','VeraBuildRoute.ets')),agent=load(path.join(base,'agent','VeraAgent.ets')),agentHost=load(path.join(base,'agent','AgentHost.ets'));
  // side.selectUi answers selectUiForPrompt and side.editLayout answers the resolved-layout editor.
  const side={compose:false,selectUi:async()=>null,editLayout:async()=>{throw Error('No layout edit set')},
    editProgram:async()=>{throw Error('No program edit set')},askJev:async()=>''};
  function notBuilt(){return Object.assign(new route.RouteOutcome(),{kind:route.OUTCOME_NOT_BUILT,reason:'test'});}
  async function settle(c){for(let i=0;i<5;i++)await new Promise(r=>setTimeout(r,0));if(c.pending)await c.pending;}
  function page(){
    const src=read('entry/src/main/ets/pages/GeneratePage.ets');
    const icons=read('entry/src/main/ets/components/IconPicker.ets');
    const preview=ts.createSourceFile('VeraPreview.ts',read('entry/src/main/ets/components/VeraPreview.ets'),ts.ScriptTarget.Latest,true);
    const controller=preview.statements.find(node=>ts.isClassDeclaration(node)&&node.name.text==='VeraPreviewController');
    assert(controller,'Preview controller class');
    const prefix=icons.slice(0,icons.indexOf('@Component')).replace(/^import .*$/gm,'').replace(/^export /gm,'')+'\n'+src.slice(0,src.indexOf('@Component')).replace(/^import .*$/gm,'');
    const code=prefix+'\n'+controller.getText(preview).replace(/^export /,'')+'\nclass Controller { saveIcon = DEFAULT_APP_ICON; previewController = new VeraPreviewController(); '+['beginOperation','resetRunMetrics','startFresh','startNew','openWhole','setFullscreen','aboutToDisappear','hostContext','callModel','runAttempt','doRefine','traceEnd','closeRun','doGenerate','tryRoute','traceAgent','showAgent','settleQuestion','askPerson','startAttemptOne','tryStructuralEdit','confirmScreenRemovals','appElapsed','finishRemovalWait','screensKept','refineWithModel','refineByEdits','stopGeneration','originLabel','metricWork','beginMetricAttempt','recordWriterInvocation','recordSideInvocation','markMetricsPartial','writeRunLog','finishMetrics','failRefinement','editSurface','makeWidgetAlone','runCompileMs','runLlmMs','acceptRequest','copyMetrics','modelRequestHistory','prepareRequest','currentBase','hasResult','doSave','confirmName','cancelName','afterSave','close','commitSave','keepWidget','versionCount','isSaved'].map(n=>method(src,n)).join('\n')+' } module.exports=Controller;';
    const compiled=ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020},reportDiagnostics:true});
    assert.equal((compiled.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,'Extracted generation controller syntax');
    const versions=[],projects=[],toasts=[],scrollEdges=[];
    const globals={...load(path.join(base,'SelectorMetrics.ets')),
      ...load(path.join(base,'RunStages.ets')),
      WIDGET_ASK:'Widget: ',editSurfaceProgram:async()=>{throw Error('surface failure')},writeWidget:async()=>{throw Error('widget failure')},
      ...load(path.join(base,'RunBreakdown.ets')), ...load(path.join(base,'RunOutcome.ets')), ...load(path.join(base,'RunFeatures.ets')),
      RunLogRecord:load(path.join(base,'VeraRunLog.ets')).RunLogRecord,appendRunLog:(_dir,rec)=>runLogs.push(rec),AppRouteParams:load(path.join(base,'AppNavigation.ets')).AppRouteParams,
      ...load(path.join(base,'AppName.ets')),withoutWidgetRequests:load(path.join(base,'ProjectText.ets')).withoutWidgetRequests,
      veraStateStamp:load(path.join(base,'VeraStateStamp.ets')).veraStateStamp,hasWidgetFunction:load(path.join(base,'WidgetStatus.ets')).hasWidgetFunction,refreshProjectListForms:()=>{},
      store:{createProject(name,icon){const project={id:'project-'+(projects.length+1),name,icon};projects.push(project);return project;},
        createVersion(projectId,source,vbc2,note,prompt,origin,composition,lastPrompt,parentVersionId,metrics){const version={id:'version-'+(versions.length+1),projectId,source,vbc2,note,prompt,origin,composition,lastPrompt,parentVersionId,metrics};versions.push(version);return version;},
        listVersions:projectId=>versions.filter(version=>version.projectId===projectId),
        getVersion:(projectId,versionId)=>versions.find(version=>version.projectId===projectId&&version.id===versionId)||null},
      animateTo:(options,update)=>update(),Curve:{EaseInOut:0},Edge:{Top:'top'},ensureCapabilities:async()=>{},logStep:()=>{},logMark:()=>{},trace:(name,fields)=>{traces.push({name,fields});},
      OperationController,throwIfCancelled,http,ModelGateway,ModelSettings,surfaceRouteEnabled:()=>false,refineEditEnabled:()=>false,drawsSurface:()=>false,
      composeEnabled:()=>side.compose,askSelector:()=>assert.fail('Unexpected selector call'),templateSelectEnabled:()=>true,
      buildScreen:(...a)=>tpl.build(...a),RouteRequest:route.RouteRequest,RouteOutcome:route.RouteOutcome,OUTCOME_NOT_BUILT:route.OUTCOME_NOT_BUILT,OUTCOME_AGENT:route.OUTCOME_AGENT,OUTCOME_CANCELLED:route.OUTCOME_CANCELLED,
      AgentRequest:agent.AgentRequest,appAgentHost:(status,preview,cancelled,language,surfaceGuide,cancellation)=>Object.assign(new agentHost.AgentHost(),{status,preview,language,surfaceGuide,cancellation,cancelled:()=>cancelled()||cancellation.isCancelled(),askJev:body=>side.askJev(body,cancellation)}),traceCompile:()=>{},...(({addStage,appMs,yourMs,WHO_MODEL,WHO_PHONE})=>({addStage,appMs,yourMs,WHO_MODEL,WHO_PHONE}))(load(path.join(base,'RunStages.ets'))),...(({serviceNotes,serviceTrouble,resetServiceHealth})=>({serviceNotes,serviceTrouble,resetServiceHealth}))(load(path.join(base,'ServiceHealth.ets'))),...(({toolCalls,resetToolLog})=>({toolCalls,resetToolLog}))(load(path.join(base,'ToolLog.ets'))),settings,deepseek:deep.deepseek,
      GenerationRequest:codegen.GenerationRequest,CodeGenHarness,ToolLoopResult,ToolLoopObserver,ModelInvocation,ModelPricing:pricingMod.ModelPricing,ModelRates:pricingMod.ModelRates,RunTelemetry:telemetryMod.RunTelemetry,compileVeraSource:compiler.compileVeraSource,CompileError:compiler.CompileError,appUsesWidgetError:compiler.appUsesWidgetError,
      repairPrompt:repairMod.repairPrompt,applyRepair:repairMod.applyRepair,smokeRun:load(path.join(base,'VeraSmoke.ets')).smokeRun,
      spliceWidget:compiler.spliceWidget,carryWidget:compiler.carryWidget,widgetRepairNote:load(path.join(base,'VeraWidgetRefine.ets')).widgetRepairNote,validateWidgetOffMain:load(path.join(base,'agent/WidgetCheckTask.ets')).validateWidgetOffMain,
      selectUiForPrompt:(...a)=>side.selectUi(...a),describeCatalogForPrompt:()=>'',UI_TOOL_NOTE:'',
      compositionFromJson:load(path.join(base,'VeraComposition.ets')).compositionFromJson,compositionToJson:()=>'EDITED-RECORD',
      editLayout:(...a)=>side.editLayout(...a),editProgram:(...a)=>side.editProgram(...a),
      VersionMetrics:class{constructor(){Object.assign(this,{provider:'',model:'',elapsedMs:0,runs:0,attempts:0,inputTokens:-1,cacheHitTokens:-1,outputTokens:-1,estimatedUsd:-1,partial:true});}},
      ...(({appRefinementNote,refinementKept,removedAppScreens,smokeRefinement,sourceScreenIds})=>({appRefinementNote,refinementKept,removedAppScreens,smokeRefinement,sourceScreenIds}))(load(path.join(base,'VeraAppRefine.ets'))),
      localModelConfig:{release:{rewrites:false}},rewriteProgram:async()=>{throw Error('No local rewrite expected')},

      ...load(path.join(base,'codewriter/routing/CodeRequestRouter.ets')),
      };
    const mod={exports:{}};new Function('module',...Object.keys(globals),compiled.outputText)(mod,...Object.values(globals));
    const c=new mod.exports();
    c.previewController.attach(async()=>'');
    const host={filesDir:'/fixture',resourceManager:{}};
    c.getUIContext=()=>({getHostContext:()=>host,animateTo:(options,update)=>update(),getPromptAction:()=>({showToast:toast=>toasts.push(toast)})});
    Object.assign(c,{recordBench:'',layoutStateActive:false,layoutPreviewId:0,resourcesLoaded:true,runOnOpen:false,projectId:'',baseVersionId:'',baseVersionNumber:0,nextVersionNumber:1,savedVbc2:'',naming:false,saveName:'',iconsOpen:false,leaveAfterSave:false,closing:false,pendingBase:null,acceptedBase:null,versions,projects,toasts,scrollEdges,scroller:{scrollEdge:edge=>scrollEdges.push(edge)},pathStack:{pop(){}},activeOperation:new OperationController(),pageLife:new OperationController(),skillText:'',promptTemplate:skill,surfaceGuide:'',liveState:'',stages:[],sideCalls:[],disposed:false,keyboardWindow:null,lastRequest:'',questionText:'',questionOptions:[],questionFallback:0,answerQuestion:null,attempt:1,systemPrompt:skill,uiSelected:[],previousSource:'',failedSource:'',
      attempts:[],compiledVbc2:'',cancelRequested:false,completionBase:'',completionBaseVbc2:'',completionComposition:'',compositionJson:'',templateKinds:[],modelWrote:false,runId:0,prompt:'',refinePrompt:'',carriedState:'',repairByEdit:true,genStartTime:Date.now(),generatedSource:'',generating:true,
      snapshotRequestId:0,snapshotting:false,previewVbc2:'',
      metricHistory:[],metricRoute:'',metricSelection:-1,metricHistoryAtStart:0,questionWaitStarted:null,questionWaitMs:0,removalWaitStarted:0,removalWaitMs:0,metricFeatures:[],
      telemetry:new telemetryMod.RunTelemetry(new pricingMod.ModelPricing('', '')),metricRunId:-1,metricPendingRuns:new Set(),metricStaleRuns:new Set(),runGateway:newGateway(),
      requestHistory:'',pendingHistory:'',pendingRequest:'',acceptedRequest:'',acceptedComposition:'',acceptedOrigin:'',acceptedMetrics:null,compiledSource:'',totalMs:0,baseError:''});
    c.addToProgram=()=>{};c.currentRun=()=>null;c.startRun=()=>{};
    const runAttempt=c.runAttempt,callModel=c.callModel;
    c.runAttempt=(ask,feedback,operation=c.activeOperation)=>runAttempt.call(c,ask,feedback,operation);
    c.callModel=(request,onToken,run=c.runId,operation=c.activeOperation)=>callModel.call(c,request,onToken,run,operation);
    c.startAttemptOne=(ask,operation)=>{c.pending=c.runAttempt(ask,'',operation);};
    return c;
  }
  function compilerError(source){try{compiler.compileVeraSource(source);throw Error('Fixture compiled unexpectedly');}catch(e){assert(e instanceof compiler.CompileError);return e.message;}}
  const serviceHealth=load(path.join(base,'ServiceHealth.ets')),toolLog=load(path.join(base,'ToolLog.ets'));
  function staleRunMetrics(c){
    serviceHealth.resetServiceHealth();toolLog.resetToolLog();
    serviceHealth.noteService(serviceHealth.SERVICE_JEV,false,'stale service failure');
    toolLog.noteTool('find_sdk_function','stale lookup',37,false,'stale tool failure');
    Object.assign(c,{attempt:3,attempts:[{attempt:3,success:false}],totalMs:9876,sideCalls:[{inputTokens:71}],stages:[{name:'stale stage',ms:123}],
      services:serviceHealth.serviceNotes(),troubleNote:serviceHealth.serviceTrouble(),tools:toolLog.toolCalls()});
    for(const key of ['attempts','sideCalls','stages','services','tools'])assert.equal(c[key].length,1);
    assert(c.troubleNote.length>0);
  }
  function assertRunMetricsCleared(c){
    assert.equal(c.attempt,1);assert.equal(c.totalMs,0);assert.equal(c.troubleNote,'');
    for(const key of ['attempts','sideCalls','stages','services','tools'])assert.deepEqual(c[key],[],key);
    assert.deepEqual(serviceHealth.serviceNotes(),[]);assert.equal(serviceHealth.serviceTrouble(),'');assert.deepEqual(toolLog.toolCalls(),[]);
  }
  function acceptedState(c){
    const keys=['compiledSource','compiledVbc2','requestHistory','acceptedRequest','acceptedBase','acceptedComposition','acceptedOrigin','acceptedMetrics'];
    return Object.fromEntries(keys.map(key=>[key,c[key]]));
  }
  function staleAcceptedState(c){
    Object.assign(c,{compiledSource:example,compiledVbc2:'accepted bytecode',requestHistory:'Original request',acceptedRequest:'Accepted request',
      acceptedBase:{compiledSource:'Earlier source'},acceptedComposition:'accepted composition',acceptedOrigin:'accepted origin',
      acceptedMetrics:{provider:'DeepSeek',model:'test-model',runs:2,attempts:4,elapsedMs:3456,inputTokens:101,cacheHitTokens:61,outputTokens:23,estimatedUsd:0.25,partial:false}});
    Object.assign(c.telemetry.totals,c.acceptedMetrics);
  }
  await runAsync('Generate resetRunMetrics clears snapshots and real logs idempotently without resetting cumulative or accepted state',async()=>{
    reset();const c=page();staleRunMetrics(c);staleAcceptedState(c);
    c.metricRunId=17;c.metricPendingRuns.add(17);c.metricStaleRuns.add(16);
    c.program={runs:2,attempts:4,ms:3456,llmMs:3000,compileMs:456,inputTokens:101,cacheHitTokens:61,outputTokens:23};c.runs=[{request:'Accepted run'}];
    const totals=c.telemetry.totals,accepted=structuredClone(acceptedState(c)),program=structuredClone(c.program),runs=structuredClone(c.runs);
    const tracked={metricRunId:c.metricRunId,metricPendingRuns:[...c.metricPendingRuns],metricStaleRuns:[...c.metricStaleRuns]};
    const before=structuredClone(totals),owner=c.activeOperation,run=c.runId;
    for(let i=0;i<2;i++){
      c.resetRunMetrics();assertRunMetricsCleared(c);assert.equal(c.telemetry.totals,totals);assert.deepEqual({...c.telemetry.totals},before);
      assert.deepEqual(acceptedState(c),accepted);assert.deepEqual(c.program,program);assert.deepEqual(c.runs,runs);assert.equal(c.activeOperation,owner);assert.equal(c.runId,run);
      for(const [key,value] of Object.entries(tracked))assert.deepEqual(c[key] instanceof Set?[...c[key]]:c[key],value,key);
    }
    assert.equal(requests.length,0);return {resets:2,realLogsCleared:true,cumulativeAndAcceptedStatePreserved:true};
  });
  await runAsync('Generate New clears stale run metrics and saved project state through actual startFresh and startNew before any generation',async()=>{
    reset();const c=page();c.generating=false;staleRunMetrics(c);staleAcceptedState(c);
    Object.assign(c,{projectId:'saved-project',savedVbc2:'saved bytecode',historyOpen:true,liveState:'live',carriedState:'carried',baseVersionId:'saved-version',baseVersionNumber:5,
      baseError:'stale error',previousSource:'previous source',pendingHistory:'pending history',pendingRequest:'pending request',pendingBase:{compiledSource:'pending base'},rewriting:true,
      generatedSource:'generated source',compositionJson:'composition',templateKinds:['chart'],modelWrote:true,previewVbc2:'preview bytecode',previewNote:'preview',compiled:true,
      compileErrors:'old errors',prompt:'old prompt',refinePrompt:'old refinement',lastRequest:'last request',status:'Old status',draft:'old draft',fullscreen:true,requestOpen:true,
      runs:[{request:'old run'}],program:{runs:2,attempts:4,ms:3456,inputTokens:101},metricRunId:17});
    c.projects.push({id:'saved-project',name:'Saved app'});c.versions.push({id:'saved-version',projectId:'saved-project'});
    let starts=0,generations=0,transports=0,resets=0;
    const startNew=c.startNew,resetMetrics=c.resetRunMetrics,originalFactory=transportFactory,owner=c.activeOperation,run=c.runId;
    c.startNew=()=>{starts++;return startNew.call(c);};c.resetRunMetrics=()=>{resets++;return resetMetrics.call(c);};
    const unexpected=()=>{generations++;throw Error('New must not generate');};
    c.doGenerate=c.refineWithModel=c.startAttemptOne=c.runAttempt=c.callModel=unexpected;
    transportFactory=()=>{transports++;throw Error('New must not create a transport');};
    try{
      for(let i=0;i<2;i++){
        c.startFresh();assertRunMetricsCleared(c);
        for(const key of ['projectId','savedVbc2','liveState','carriedState','baseVersionId','baseError','previousSource','requestHistory','pendingHistory','pendingRequest','acceptedRequest',
          'acceptedComposition','acceptedOrigin','compiledSource','compiledVbc2','generatedSource','compositionJson','previewVbc2','previewNote','compileErrors','prompt','refinePrompt','lastRequest','status','draft'])assert.equal(c[key],'',key);
        for(const key of ['pendingBase','acceptedBase','acceptedMetrics'])assert.equal(c[key],null,key);
        for(const key of ['historyOpen','rewriting','modelWrote','compiled','fullscreen','requestOpen','composerOpen','generating'])assert.equal(c[key],false,key);
        assert.deepEqual(c.templateKinds,[]);assert.deepEqual(c.runs,[]);
        assert.deepEqual({...c.program},{runs:0,attempts:0,ms:0,llmMs:0,compileMs:0,inputTokens:0,cacheHitTokens:0,outputTokens:0});
        assert.deepEqual({...c.telemetry.totals},{provider:'',model:'',elapsedMs:0,runs:0,attempts:0,inputTokens:-1,cacheHitTokens:-1,outputTokens:-1,estimatedUsd:-1,partial:true});
        assert.equal(c.metricRunId,-1);assert.equal(c.baseVersionNumber,0);assert.equal(c.nextVersionNumber,1);assert.equal(c.tab,'preview');
        assert.deepEqual(c.metricHistory,[]);
        assert.equal(c.activeOperation,owner);assert.equal(owner.isCancelled(),false);assert.equal(c.runId,run);
      }
      assert.equal(starts,2);assert.equal(resets,2);assert.deepEqual(c.scrollEdges,['top','top']);
      assert.equal(generations,0);assert.equal(transports,0);assert.equal(requests.length,0);assert.equal(c.projects.length,1);assert.equal(c.versions.length,1);
    }finally{transportFactory=originalFactory;}
    return {actualStartNewCalls:starts,resets,realLogsCleared:true,generations,transports,savedDataNotDeleted:true};
  });
  await runAsync('Generate entry points share resetRunMetrics while held transports preserve cumulative and accepted metrics',async()=>{
    let scenarios=0;
    for(const action of ['doGenerate','refineWithModel']){
      reset();const c=page(),clients=[],originalFactory=transportFactory;staleRunMetrics(c);staleAcceptedState(c);c.generating=false;
      c.prompt='A new request';
      const totals=c.telemetry.totals,before=structuredClone(totals),accepted=structuredClone(acceptedState(c)),resetMetrics=c.resetRunMetrics;
      let resets=0,pending;
      c.resetRunMetrics=()=>{
        const cumulative=structuredClone(c.telemetry.totals);resets++;resetMetrics.call(c);assertRunMetricsCleared(c);
        assert.equal(c.telemetry.totals,totals);assert.deepEqual({...c.telemetry.totals},cumulative);assert.deepEqual(acceptedState(c),accepted);
      };
      transportFactory=()=>{
        assert.equal(resets,1,action+' must use the common reset once');assertRunMetricsCleared(c);
        const client=transport();clients.push(client);return client;
      };
      try{
        c[action](...(action==='refineWithModel'?['A model change']:[]));pending=c.pending;
        await until(()=>requests.length===1);assertRunMetricsCleared(c);assert.equal(resets,1);assert.equal(c.generating,true);
        assert.equal(c.telemetry.totals,totals);assert.deepEqual(acceptedState(c),accepted);
        assert.equal(c.telemetry.totals.runs,before.runs+1);assert.equal(c.telemetry.totals.attempts,before.attempts+1);
        for(const key of ['elapsedMs','inputTokens','cacheHitTokens','outputTokens','estimatedUsd'])assert.equal(c.telemetry.totals[key],before[key],action+' '+key);
        c.stopGeneration();clients.forEach(client=>client.finish());await promptly(pending);
        assert.deepEqual(acceptedState(c),accepted);assert.equal(clients[0].destroyed,1);scenarios++;
      }finally{c.activeOperation.cancel();clients.forEach(client=>client.finish());if(pending)await pending;transportFactory=originalFactory;}
    }
    return {scenarios,commonResetCalls:scenarios,heldTransports:true,cumulativeAndAcceptedMetricsPreserved:true};
  });
  await runAsync('Shared generation token limit is 32768',async()=>{
    assert.equal(new codegen.GenerationRequest().maxTokens,32768);return {maxTokens:32768};
  });
  await runAsync('Generate screen uses scoped host context and reports its absence',async()=>{
    reset();const c=page();assert.equal(c.hostContext().filesDir,'/fixture');
    c.getUIContext=()=>({getHostContext:()=>undefined});
    await assert.rejects(c.callModel(new codegen.GenerationRequest(),()=>{}),/Generate host context is unavailable/);
    assert.equal(c.status,'Generate host context is unavailable');assert.equal(requests.length,0);
    return {scopedContext:true,missingContextReported:true,modelRequests:0};
  });
  await runAsync('Generate lifecycle Stop and disappearance cancel only their owner and scoped transports',async()=>{
    const originalStop=deep.deepseek.stop;
    let cloudStops=0,ownerCancels=0;
    deep.deepseek.stop=()=>{cloudStops++;};
    try{
      for(const action of ['stopGeneration','aboutToDisappear']){
        {
          const c=page();
          c.runId=7;c.metricPendingRuns.add(7);
          const owner=c.activeOperation;owner.onCancel(()=>{ownerCancels++;});
          let answer='pending',detached=0;c.answerQuestion=value=>{answer=value;};
          c.keyboardListener=()=>{};
          c.keyboardWindow={off(event,listener){assert.equal(event,'keyboardHeightChange');assert.equal(listener,c.keyboardListener);detached++;}};
          const before=[cloudStops,ownerCancels];
          c[action]();
          const expected=[before[0],before[1]+1];
          assert.deepEqual([cloudStops,ownerCancels],expected);
          assert.equal(owner.isCancelled(),true);assert.equal(c.cancelRequested,true);assert.equal(c.generating,false);
          assert.equal(c.runId,8);assert.equal(c.telemetry.totals.partial,true);assert(c.metricStaleRuns.has(7));
          assert.equal(answer,null);
          c.aboutToDisappear();c.aboutToDisappear();assert.equal(detached,1);assert.equal(c.keyboardWindow,null);
          assert.deepEqual([cloudStops,ownerCancels],expected);
        }
      }
      {
        const c=page();c.generating=false;
        let answer='pending';c.answerQuestion=value=>{answer=value;};
        const before=cloudStops,run=c.runId;c.aboutToDisappear();
        assert.equal(cloudStops,before,'Idle disposal must not stop another consumer');
        assert.equal(c.activeOperation.isCancelled(),true);assert.equal(c.disposed,true);
        assert.equal(c.runId,run+1);assert.equal(answer,null);
      }
    }finally{deep.deepseek.stop=originalStop;}
    return {cloudStops,ownerCancels,idleDisposalSafe:true};
  });
  await runAsync('Generate disappearance rejects a late model result',async()=>{
    reset();const c=page();let finishOld;
    c.callModel=()=>new Promise(resolve=>{finishOld=resolve;});
    const pending=c.runAttempt('first','');
    for(let i=0;i<5&&!finishOld;i++)await new Promise(resolve=>setTimeout(resolve,0));
    assert(finishOld,'Model call must have started');c.aboutToDisappear();
    finishOld(conversationResult({text:example}));await pending;
    assert.notEqual(c.compiledSource,example);assert.equal(c.attempts.length,0);assert.equal(c.generating,false);
    return {staleResultIgnored:true};
  });
  await runAsync('Generate screen first candidate compiles with uniform settings and metrics',async()=>{
    reset();responses.push(example);const c=page();await c.runAttempt('An editable amount log.','');
    assert.equal(c.compiled,true);assert.equal(c.compiledSource,example);assert.equal(requests.length,1);assertUniform();
    assert.equal(c.attempts[0].thinking,true);assert.equal(c.attempts[0].success,true);
    return {attempts:1,thinking:requests[0].thinking.type,maxTokens:requests[0].max_tokens,metricsThinking:c.attempts[0].thinking};
  });
  await runAsync('Generate Save names a new app and keeps accepted source, history, metrics and version ancestry',async()=>{
    reset();responses.push(example);const c=page();
    c.prepareRequest('An editable amount log.');c.runId++;
    await c.runAttempt('An editable amount log.','');
    assert.equal(c.compiled,true);assertUniform();
    const accepted=c.currentBase();c.generatedSource='function broken(';
    await c.doSave();assert.equal(c.naming,true);assert.equal(c.projects.length,0);assert.equal(c.versions.length,0);
    assert.equal(c.saveName,load(path.join(base,'AppName.ets')).suggestAppName(example,c.acceptedRequest));
    assert(c.saveIcon.length>0);c.cancelName();assert.equal(c.naming,false);assert.equal(c.projects.length,0);
    await c.doSave();c.saveName='Amount log';await c.confirmName();
    assert.equal(c.projects.length,1);assert.equal(c.projects[0].name,'Amount log');assert.equal(c.projects[0].icon,c.saveIcon);
    assert.equal(c.versions.length,1);const saved=c.versions[0];
    assert.deepEqual([saved.source,saved.vbc2,saved.prompt,saved.lastPrompt,saved.origin,saved.composition,saved.metrics],
      [accepted.compiledSource,accepted.compiledVbc2,accepted.requestHistory,accepted.acceptedRequest,accepted.acceptedOrigin,accepted.acceptedComposition,accepted.acceptedMetrics]);
    assert.equal(saved.parentVersionId,'');assert.equal(c.baseVersionId,saved.id);assert.equal(c.baseVersionNumber,1);
    assert.equal(c.nextVersionNumber,2);assert.equal(c.isSaved(),true);assert.equal(c.naming,false);
    await c.doSave();assert.equal(c.projects.length,1);assert.equal(c.versions.length,1);assert.equal(c.toasts.length,1);
    const refined=example.replace('size: 25','size: 30');assert.notEqual(refined,example);
    responses.push(refined);c.prepareRequest('Change the amount to 30.');c.runId++;
    await c.runAttempt('Change the amount to 30.','');assert.equal(c.compiledSource,refined);assert.equal(c.isSaved(),false);
    await c.doSave();assert.equal(c.projects.length,1);assert.equal(c.versions.length,2);
    assert.equal(c.versions[1].source,refined);assert.equal(c.versions[1].vbc2,c.compiledVbc2);assert.equal(c.isSaved(),true);
    assert.equal(c.versions[1].parentVersionId,saved.id);assert.equal(c.baseVersionNumber,2);assert.equal(c.nextVersionNumber,3);
    assert.equal(c.toasts.length,2);return {namedProjects:1,savedVersions:2,acceptedPairPreserved:true,versionAncestry:true};
  });
  await runAsync('Generate Save continues when the widget registry is unavailable',async()=>{
    const previous=read('tools/vera-harness/examples/widget-counter.vera').replace('return widget(state);','return ui.Column("default", [ui.Text("body", "Counter")]);');
    const withoutWidget=compiler.withoutWidget(previous);
    for(const canCarry of [true,false]){
      const c=page(),source=canCarry?withoutWidget:withoutWidget.replace(/\bcount\b/g,'total');
      const vbc2=compiler.compileVeraSource(source).vbc2;
      const baseVbc2=compiler.compileVeraSource(previous).vbc2;
      c.versions.push({id:'version-1',projectId:'project-1',source:previous,vbc2:baseVbc2});
      Object.assign(c,{generating:false,projectId:'project-1',baseVersionId:'version-1',nextVersionNumber:2,
        savedVbc2:baseVbc2,compiledSource:source,compiledVbc2:vbc2});
      c.readWidgetCards=async()=>{throw Error('registry unavailable');};
      assert.equal(await c.commitSave(),true,c.status);
      assert.equal(c.versions.length,2);
      const saved=c.versions[1];
      assert.equal(saved.source,canCarry?compiler.carryWidget(source,previous):source);
      assert.equal(saved.vbc2,compiler.compileVeraSource(saved.source).vbc2);
      assert.equal(c.toasts[0].message,canCarry?'Saved as version 2':'Saved as version 2. Existing home-screen cards may show "Open app"');
    }
    return {widgetPreservedWhenCompatible:true,warningWhenIncompatible:true};
  });
  await runAsync('Generate screen cancellation during capability wait sends no model request',async()=>{
    reset();const c=page();const pending=c.runAttempt('A counter.','');c.cancelRequested=true;await pending;
    assert.equal(requests.length,0);assert.equal(c.status,'Stopped');assert.equal(c.generating,false);
    return {modelRequests:0,status:c.status};
  });
  await runAsync('Generate screen compiler retry retains exact source and diagnostics',async()=>{
    reset();const broken='function broken(';const diagnostic=compilerError(broken);responses.push(broken,example);
    const c=page();await c.runAttempt('An editable amount log.','');assert.equal(c.compiled,true);assert.equal(c.attempt,2);assertUniform();
    assert.equal(requests[1].messages[1].content,broken);assert(requests[1].messages.at(-1).content.includes(diagnostic));
    assert(c.attempts.every(m=>m.thinking));assert.equal(c.attempts[0].success,false);assert.equal(c.attempts[1].success,true);
    return {attempts:2,exactFailedSource:true,exactCompilerDiagnostics:true,allMetricsThinking:true};
  });
  await runAsync('Generate screen refinement first attempt retains current compiled source',async()=>{
    reset();responses.push(example);const c=page();c.generating=false;c.compiledSource=example;c.refinePrompt='Change the amount to 30.';await c.doRefine();await c.pending;
    assert.equal(c.compiled,true);assertUniform();assert.equal(requests[0].messages[1].content,example);
    assert(requests[0].messages.at(-1).content.includes(c.refinePrompt||'Change the amount to 30.'));
    assert.equal(c.attempts[0].thinking,true);return {attempts:1,currentSourcePreserved:true};
  });
  await runAsync('Generate screen all three compiler attempts use uniform settings',async()=>{
    reset();responses.push('function broken(','function broken(','function broken(');const c=page();await c.runAttempt('An amount log.','');
    assert.equal(c.attempts.length,3);assert.equal(c.generating,false);assert(c.compileErrors.length>0);assertUniform();
    return {attempts:3,terminalFailure:true};
  });
  settings.hasSelectorKey=()=>true;
  await runAsync('Generate screen ignores a stopped route run after a new Generate',async()=>{
    reset();side.compose=true;const c=page();c.generating=false;let finishOld,oldCancelled;
    tpl.build=(_r,host)=>{oldCancelled=host.cancelled;return new Promise(r=>{finishOld=r;});};
    c.prompt='first';c.doGenerate();c.stopGeneration();
    tpl.build=()=>new Promise(()=>{});c.prompt='second';c.doGenerate();side.compose=false;
    assert.equal(oldCancelled(),true,'the stopped run sees itself cancelled');
    finishOld(notBuilt());await settle(c);
    assert.equal(c.attempts.length,0,'the stopped run starts no attempt');assert.equal(c.generating,true);
    return {staleRunCancelled:true,newRunKept:true};
  });
  // A Stop followed by a new run resets cancelRequested, so each await below must see the old run as stale by its runId.
  function stopThenGenerate(c){c.stopGeneration();c.startAttemptOne=()=>{};c.prompt='second';c.doGenerate();}
  await runAsync('Generate screen ignores a stopped UI selection after a new Generate',async()=>{
    reset();const c=page();c.skillText=skill;c.promptTemplate=skill;let finishOld,attempts=0;
    side.selectUi=()=>new Promise(r=>{finishOld=r;});c.runAttempt=async()=>{attempts++;};
    const old=Object.getPrototypeOf(c).startAttemptOne.call(c,'first',c.activeOperation);stopThenGenerate(c);
    finishOld(new Set(['Text']));await old;
    assert.deepEqual(c.uiSelected,[]);assert.equal(attempts,0,'the stopped run makes no attempt');assert.equal(c.generating,true);
    return {staleRunIgnored:true};
  });
  await runAsync('Generate screen ignores a stopped model answer after a new Generate',async()=>{
    reset();const c=page();let finishOld;
    c.callModel=()=>new Promise(r=>{finishOld=r;});
    const old=c.runAttempt('first','');stopThenGenerate(c);
    finishOld(conversationResult({text:example}));await old;
    assert.notEqual(c.compiledSource,example);assert.equal(c.attempts.length,0);assert.equal(c.generating,true);
    return {staleRunIgnored:true};
  });
  const layoutRecord=JSON.stringify({v:3,recipe:'fixture',blocks:[{kind:'checklist'}]});
  await runAsync('Generate refines a saved legacy record without selecting a layout',async()=>{
    reset();const c=page();c.generating=false;c.compiledSource=example;
    c.compositionJson=JSON.stringify({v:1,blocks:[{kind:'checklist'}]});
    side.editLayout=()=>assert.fail('Legacy record must not reach the layout editor');
    responses.push(example);await c.tryStructuralEdit('Change the amount to 30.');await c.pending;
    assert.equal(requests.length,1);assert.equal(requests[0].messages[1].content,example);
    assert.equal(c.compiled,true);return {sourcePreserved:true};
  });
  await runAsync('Generate screen ignores a stopped layout edit after a new Generate',async()=>{
    reset();const c=page();c.compositionJson=layoutRecord;let finishOld;
    side.editLayout=()=>new Promise(r=>{finishOld=r;});
    const old=c.tryStructuralEdit('enable editing');stopThenGenerate(c);
    finishOld({applied:true,note:'n',source:'EDITED',vbc2:'v',composition:{kinds:()=>['chart']}});await old;
    assert.notEqual(c.compiledSource,'EDITED');assert.equal(c.generating,true);
    return {staleRunIgnored:true};
  });
  await runAsync('Generate stale layout edit cancellation is swallowed after Stop or a new owner',async()=>{
    for(const restart of [false,true]){
      reset();const c=page();c.compositionJson=layoutRecord;let rejectOld,owner;
      side.editLayout=(_ask,_record,_source,_snapshot,_select,operation)=>{owner=operation;return new Promise((_,reject)=>{rejectOld=reject;});};
      const old=c.tryStructuralEdit('enable editing');assert.equal(owner,c.activeOperation);
      if(restart)stopThenGenerate(c);else c.stopGeneration();
      const snapshot=[c.status,c.generating,c.runId,c.compiledSource,c.metricReason,c.metricHistory.length];
      assert.equal(owner.isCancelled(),true);rejectOld(cancellationError());await promptly(old);
      assert.deepEqual([c.status,c.generating,c.runId,c.compiledSource,c.metricReason,c.metricHistory.length],snapshot);
      if(restart)assert.notEqual(c.activeOperation,owner);
    }
    return {cancelledRejectionsSwallowed:2,newRunUntouched:true};
  });
  await runAsync('Generate beginOperation replaces only its owner and settles its question',async()=>{
    const c=page(),old=c.activeOperation,independent=new OperationController();let cancelled=0,answered=0;
    old.onCancel(()=>{cancelled++;});c.answerQuestion=value=>{assert.equal(value,null);answered++;};
    const next=c.beginOperation();assert.equal(old.isCancelled(),true);assert.equal(next,c.activeOperation);
    assert.notEqual(next,old);assert.equal(next.isCancelled(),false);assert.equal(independent.isCancelled(),false);
    assert.equal(cancelled,1);assert.equal(answered,1);assert.equal(c.answerQuestion,null);
    return {oldOwnerCancelled:true,newOwnerActive:true,questionSettledOnce:true};
  });
  async function ownership(cancelGenerate){
    let scenarios=0;
    for(const kind of ['widget','reply']){
      for(const action of ['stopGeneration','aboutToDisappear']){
        reset();const clients=[],c=page(),chatOwner=new OperationController();
        const originalFactory=transportFactory,originalStop=deep.deepseek.stop;
        let globalStops=0;
        deep.deepseek.stop=()=>{globalStops++;};transportFactory=()=>{const client=transport();clients.push(client);return client;};
        const observe=promise=>promise.then(value=>({value}),error=>({error}));
        let generation,conversation;
        try{
          generation=observe(c.runAttempt('An editable amount log.',''));
          await until(()=>clients[0]?.body);
          conversation=observe(kind==='widget'?
            buildWidget(skill+widget,'An editable amount log.',()=>{},'',()=>{},()=>{},chatOwner):
            new chatHarnessMod.ChatHarness(newGateway(),proposalStub()).run([{role:'assistant',text:'Continue.'}],()=>{},()=>{},new (load(path.join(base,'VeraChatStats.ets')).ReplyStats)(),()=>{},chatOwner));
          await until(()=>clients[1]?.body);
          assert.equal(clients[0].body.thinking.type,'enabled');
          if(cancelGenerate){
            c[action]();assert.equal(c.activeOperation.isCancelled(),true);await promptly(generation);
            assert.equal(clients[0].destroyed,1);assert.equal(clients[1].destroyed,0);assert.equal(chatOwner.isCancelled(),false);
            clients[0].emit('stale Generate',true);clients[0].finish();
            clients[1].emit(kind==='widget'?example:'Independent chat answer');clients[1].finish();
            const result=await promptly(conversation);assert.equal(result.error,undefined);
            if(kind==='widget'){assert.equal(result.value.error,'');assert.equal(result.value.source,example);}
            else assert.equal(result.value,'Independent chat answer');
            assert.equal(c.status,'Stopped');assert.equal(c.compiledSource,'');assert.equal(c.attempts.length,0);
          }else{
            chatOwner.cancel();const result=await promptly(conversation);assert.equal(result.error?.name,'OperationCancelledError');
            assert.equal(clients[1].destroyed,1);assert.equal(clients[0].destroyed,0);assert.equal(c.activeOperation.isCancelled(),false);
            clients[1].emit('stale Chat',true);clients[1].finish();clients[0].emit(example);clients[0].finish();await promptly(generation);
            assert.equal(c.compiled,true);assert.equal(c.compiledSource,example);assert.equal(c.attempts.length,1);
          }
          assert.equal(globalStops,0,'Controller cancellation must never call global deepseek.stop');
          for(const [index,client] of clients.entries()){assert.equal(client.destroyed,1);assert.equal(client.detached,1);}
          scenarios++;
        }finally{
          c.activeOperation.cancel();chatOwner.cancel();clients.forEach(client=>client.finish());
          await Promise.all([generation,conversation]);transportFactory=originalFactory;deep.deepseek.stop=originalStop;
        }
      }
    }
    return {scenarios,globalStops:0,independentOwners:true};
  }
  await runAsync('Generate Stop and lifecycle disposal preserve independent Chat engine ownership',()=>ownership(true));
  await runAsync('Chat owner cancellation preserves independent Generate engine ownership',()=>ownership(false));
  await runAsync('Generate metadata uses per-result usage and timing despite different singleton metrics',async()=>{
    reset();const c=page();c.prepareRequest('An editable amount log.');c.runId++;
    const result=conversationResult({text:example,inputTokens:101,outputTokens:23,cacheHitTokens:61,finishReason:'stop',prefillMs:37,thinkMs:83,toolRounds:2});
    await patched(['lastCacheHitTokens','lastFinishReason','lastPrefillMs','lastThinkMs','lastToolRounds'].map(name=>[deep.deepseek,name,()=>{throw Error('Singleton metadata read: '+name);}]),async()=>{
      c.callModel=async()=>{c.recordWriterInvocation(c.runId,conversationInvocation({inputTokens:101,outputTokens:23,cacheHitTokens:61}));return result;};await c.runAttempt('An editable amount log.','');
    });
    assert.equal(c.compiled,true);const metric=c.attempts[0];
    assert.deepEqual([metric.inputTokens,metric.outputTokens,metric.cacheHitTokens,metric.finishReason,metric.ttftMs,metric.thinkMs],[101,23,61,'stop',37,83]);
    assert.deepEqual([c.acceptedMetrics.inputTokens,c.acceptedMetrics.outputTokens,c.acceptedMetrics.cacheHitTokens,c.acceptedMetrics.attempts],[101,23,61,1]);
    return {perResultUsage:true,perResultTiming:true,singletonReads:0};
  });
  await runAsync('Generate per-result finish reason length selects rewrite repair despite singleton stop',async()=>{
    for(const finish of ['length','stop']){
      reset();const c=page(),sent=[];const broken='function incomplete(';
      c.callModel=async request=>{sent.push(request);return conversationResult({text:sent.length===1?broken:example,finishReason:sent.length===1?finish:'stop'});};
      await patched([[deep.deepseek,'lastFinishReason',()=>finish==='length'?'stop':'length']],()=>c.runAttempt('An editable amount log.',''));
      assert.equal(c.compiled,true);assert.equal(sent.length,2);assert.equal(sent[1].previousSource,broken);
      assert.equal(sent[1].repairByEdit,finish!=='length');assert.equal(sent[1].userPrompt.includes('<<<<<<< SEARCH'),finish!=='length');
      assert.equal(/cut off at the output token limit/.test(sent[1].userPrompt),finish==='length');
      assert.equal(c.attempts[0].finishReason,finish);
    }
    return {lengthRewrites:true,stopEdits:true,singletonDisagrees:true};
  });
  await runAsync('Generate pins model settings across attempts and refreshes them on the next prepared run',async()=>{
    reset();const c=page();let model='first-run-model';
    await patched([[settings,'getCloudModel',()=>model]],async()=>{
      c.prepareRequest('First request');c.runId++;
      const request=Object.assign(new codegen.GenerationRequest(),{systemPrompt:'System',userPrompt:'A counter',toolsOff:true});
      responses.push('first answer','repair answer','next answer');
      await c.callModel(request,()=>{});
      model='next-run-model';
      await c.callModel(request,()=>{});
      assert.equal(c.telemetry.current.model,'first-run-model');
      c.prepareRequest('Next request');c.runId++;
      await c.callModel(request,()=>{});
      assert.equal(c.telemetry.current.model,'next-run-model');
      assert.deepEqual(requests.map(body=>body.model),['first-run-model','first-run-model','next-run-model']);
    });
    return {firstRunRequests:2,nextRunRequests:1};
  });
  await runAsync('Generate metrics count returned writer and side spending once',async()=>{
    reset();const c=page();c.prepareRequest('Primary metrics');c.runId++;
    const invocation=new ModelInvocation();invocation.purpose='Holes';invocation.model='test-model';invocation.location='local';invocation.outcome='ok';
    invocation.usage.inputTokens=30;invocation.usage.cachedTokens=5;invocation.usage.outputTokens=7;
    c.recordSideInvocation(c.runId,invocation);
    c.recordWriterInvocation(c.runId,conversationInvocation({inputTokens:100,cacheHitTokens:20,outputTokens:10}));
    c.finishMetrics(c.runId);c.closeRun(false,0);
    assert.equal(c.telemetry.totals.inputTokens,130,'writer result plus returned side spend once');
    assert.equal(c.telemetry.totals.outputTokens,17,'writer result plus returned side spend once');
    assert.equal(c.sideCalls.length,1);
    return {side:1,totalInput:130};
  });
  await runAsync('Generate side metrics preserve repeated finish without re-adding returned spend',async()=>{
    reset();const c=page();c.prepareRequest('Side metrics');c.runId++;
    const invocation=new ModelInvocation();invocation.purpose='Text for the blocks';invocation.model='test-model';invocation.outcome='ok';
    invocation.usage.inputTokens=17;invocation.usage.cachedTokens=7;invocation.usage.outputTokens=5;
    c.recordSideInvocation(c.runId,invocation);c.finishMetrics(c.runId);c.finishMetrics(c.runId);c.closeRun(false,0);
    assert.deepEqual([c.telemetry.totals.inputTokens,c.telemetry.totals.cacheHitTokens,c.telemetry.totals.outputTokens],[17,7,5]);
    assert.equal(c.sideCalls.length,1);assert.equal(c.sideCalls[0].usage.inputTokens,17);
    return {sideCalls:1,doubleCounted:false};
  });
  await runAsync('Generate logs a completed plan when stopped and rejects old gateway telemetry',async()=>{
    reset();const c=page();c.prepareRequest('First run');c.runId++;c.generating=true;
    const oldGateway=c.runGateway;
    const {InferenceOptions,InferencePrompt}=load(path.join(base,'harness/model/Inference.ets'));
    const options=new InferenceOptions(10,false);options.traceSource='sketch';
    const prompt=InferencePrompt.withSystemUser('Plan', 'First request');
    responses.push({content:'Plan ready',usage:{prompt_tokens:30,completion_tokens:7,prompt_cache_hit_tokens:0}});
    await oldGateway.completeCloud(prompt,options);
    c.stopGeneration();
    const stopped=runLogs.at(-1);
    assert.equal(stopped.verdict,'Stopped');assert.equal(stopped.modelCalls,1);assert.equal(stopped.inputTokens,30);
    c.prepareRequest('Next run');c.runId++;
    responses.push({content:'Late reply',usage:{prompt_tokens:999,completion_tokens:1}});
    await oldGateway.completeCloud(prompt,options);
    assert.equal(c.sideCalls.length,0);assert.equal(c.telemetry.current.inputTokens,-1);
    return {stoppedCalls:1,nextRunCalls:0};
  });
  await runAsync('Generate metrics account failed invocations and ignore rejected or cancelled ones',async()=>{
    reset();const c=page();
    await patched([[settings,'getCloudModel',()=>'deepseek-flash'],[settings,'getBaseUrl',()=>'https://api.deepseek.com']],async()=>{
      c.prepareRequest('Failure metrics');c.runId++;
      c.telemetry.pricing=new pricingMod.ModelPricing('https://api.deepseek.com','deepseek-flash',()=>Date.now(),()=>new pricingMod.ModelRates(0.02,0.15,0.6));
      const failed=new ModelInvocation();failed.purpose='gen';failed.model='deepseek-flash';failed.location='cloud';failed.outcome='failed';
      failed.usage.inputTokens=1000000;failed.usage.cachedTokens=0;failed.usage.outputTokens=0;
      c.recordWriterInvocation(c.runId,failed);
      for(const outcome of ['rejected','cancelled']){
        const ignored=new ModelInvocation();ignored.purpose='gen';ignored.model='deepseek-flash';ignored.location='cloud';
        ignored.outcome=outcome;ignored.usage.inputTokens=500;ignored.usage.cachedTokens=0;ignored.usage.outputTokens=10;
        c.recordWriterInvocation(c.runId,ignored);
      }
      assert.equal(c.telemetry.writerCalls,1,'only attempted invocations are counted');
      assert.equal(c.telemetry.totals.inputTokens,1000000);
      assert.ok(Math.abs(c.telemetry.totals.estimatedUsd-0.15)<1e-9,'failed call with reported usage is priced');
      assert.equal(c.telemetry.totals.partial,true,'failed call keeps totals partial');
      c.finishMetrics(c.runId);
    });
    assert.equal(runLogs.at(-1).writerCalls,1);
    return {writerCalls:1,partial:true};
  });
  await runAsync('Generate selector metrics retain fast later phases, split counts and snapshot once per run',async()=>{
    const metrics=load(path.join(base,'SelectorMetrics.ets')),st=load(path.join(base,'RunStages.ets'));
    reset();const c=page();c.prepareRequest('Selector metrics');c.runId++;
    c.recordWriterInvocation(c.runId,conversationInvocation({inputTokens:100,cacheHitTokens:40,outputTokens:10}));
    c.telemetry.writerCalls=1;c.stages=[new st.Stage('coarse initial selection',st.WHO_JEV,500)];
    for(const ms of [8,17]){
      const call=metrics.beginSelectorCall('local-experimental','fixture',JSON.stringify({questions:{part:{}}}),c.activeOperation);
      Object.assign(call,{ms,finished:true,ok:true,answered:1});
    }
    c.finishMetrics(c.runId);c.finishMetrics(c.runId);
    const rec=runLogs.at(-1);
    assert.equal(c.metricHistory.length,1);assert.equal(c.metricHistory[0],rec);
    assert.equal(rec.writerCalls,1);assert.equal(rec.modelCalls,3);assert.equal(rec.localSelectorCalls,2);
    assert.equal(rec.selectorHttpRequests,0);assert.equal(rec.selectorMs,25);
    assert.equal(rec.inputTokens,100,'local inference adds no cloud tokens');
    assert.equal(rec.selectorCalls[0].estimatedUsd,0);
    assert.equal(st.appMs(c.stages),25,'initial coarse time replaced, all local phases retained');
    assert.equal(c.telemetry.totals.inputTokens,100,'repeated finish does not double count');
    c.prepareRequest('Next run');c.runId++;c.beginOperation();
    const remote=metrics.beginSelectorCall('typesafe','fixture','{}',c.activeOperation);
    Object.assign(remote,{ms:11,finished:true,requests:1});
    c.finishMetrics(c.runId);
    const next=runLogs.at(-1);
    assert.equal(next.selectorCalls.length,1);assert.equal(next.localSelectorCalls,0);
    assert.equal(next.selectorHttpRequests,1);assert.equal(next.estimatedUsd,-1,'unknown is not free');
    assert.equal(rec.selectorCalls.length,2,'next run does not rewrite prior record');
    return {allSelectorMs:rec.selectorMs,localCalls:2,httpRequests:0,doubleCounted:false,unknownCost:true};
  });
  await runAsync('Metrics: stopping at a planner question excludes both closed and open waits',async()=>{
    const st=load(path.join(base,'RunStages.ets'));
    reset();const c=page();let now=1000;
    await patched([[Date,'now',()=>now]],async()=>{
      c.prepareRequest('Make a log');c.runId++;c.beginOperation();c.genStartTime=now;
      const question={text:'Which unit?',options:['kg','lb'],fallback:0};
      now=1200;const first=c.askPerson(question,c.runId,c.activeOperation);
      now=1700;c.settleQuestion(1);assert.equal(await promptly(first),1);
      now=2000;const second=c.askPerson(question,c.runId,c.activeOperation);
      now=5000;c.stopGeneration();assert.equal(await promptly(second),null);
      const stopped=runLogs.at(-1);
      assert.equal(stopped.breakdown.route,'Cancelled');
      assert.equal(stopped.elapsedMs,500,'200 ms before the first prompt and 300 ms between prompts');
      assert.equal(st.yourMs(c.stages),3500);
      c.prepareRequest('Start again');c.runId++;c.beginOperation();c.resetRunMetrics();c.genStartTime=now;
      now=5080;c.finishMetrics(c.runId);
      assert.equal(runLogs.at(-1).elapsedMs,80,'no wait carries into the next request');
    });
    return {elapsedMs:500,excludedMs:3500,nextElapsedMs:80};
  });
  await runAsync('Metrics: screen-removal wait survives a rewrite and resets for the next request',async()=>{
    const st=load(path.join(base,'RunStages.ets'));
    reset();const c=page();let now=1000, answer;
    const context=c.getUIContext();
    c.getUIContext=()=>({...context,getPromptAction:()=>({showDialog:()=>new Promise(resolve=>{answer=resolve;})})});
    await patched([[Date,'now',()=>now]],async()=>{
      c.prepareRequest('Rename the app');c.runId++;c.beginOperation();c.genStartTime=now;
      now=1200;const ask=c.confirmScreenRemovals(['notes']);
      now=4200;answer({index:0});assert.deepEqual(await ask,[]);
      c.resetRunMetrics(); // The targeted edit falls back to a whole rewrite of the same request.
      now=4700;c.finishMetrics(c.runId);
      assert.equal(runLogs.at(-1).elapsedMs,700);
      assert.equal(st.yourMs(c.stages),3000);
      c.prepareRequest('Remove notes');c.runId++;c.beginOperation();c.resetRunMetrics();c.genStartTime=now;
      now=4780;const open=c.confirmScreenRemovals(['notes']);
      now=5000;c.stopGeneration();
      assert.equal(runLogs.at(-1).elapsedMs,80,'only the current request wait is excluded');
      assert.equal(st.yourMs(c.stages),220);
      answer({index:1});assert.deepEqual(await open,[],'a late confirmation cannot approve a stopped request');
      assert.equal(st.yourMs(c.stages),220);
    });
    return {elapsedMs:700,excludedMs:3000,stoppedElapsedMs:80};
  });
  await runAsync('Metrics: an answered planner prompt is counted only once when agent stages arrive',async()=>{
    const st=load(path.join(base,'RunStages.ets'));
    reset();const c=page();let now=1000;
    await patched([[Date,'now',()=>now],[tpl,'build',async(_request,host)=>{
      now=1300;
      const answer=host.ask({text:'Which unit?',options:['kg','lb'],fallback:0});
      now=1800;c.settleQuestion(1);assert.equal(await answer,1);
      now=1850; // The agent resumed later than the tap.
      const outcome=notBuilt();
      outcome.agent=new agent.AgentResult();
      outcome.agent.stages=[new st.Stage('Your answers',st.WHO_YOU,550)];
      now=2200;return outcome;
    }]],async()=>{
      c.prepareRequest('Make a log');c.runId++;c.beginOperation();c.genStartTime=now;
      await c.tryRoute('Make a log',new route.RouteRequest(),c.activeOperation);
      assert.equal(runLogs.at(-1).elapsedMs,700);
      assert.equal(st.yourMs(c.stages),500);
    });
    return {elapsedMs:700,excludedMs:500};
  });
  await runAsync('Metrics: persisting a request omits global tool calls but keeps device work',async()=>{
    const st=load(path.join(base,'RunStages.ets')),tools=load(path.join(base,'ToolLog.ets'));
    reset();const c=page();c.prepareRequest('Build a log');c.runId++;c.resetRunMetrics();
    try{
      tools.noteTool('web_search','Independent Chat lookup',250,false,'test fixture');
      c.stages=[new st.Stage('Rebuild layout',st.WHO_PHONE,14)];
      c.finishMetrics(c.runId);
      assert.equal(c.tools.length,1,'the shared entry is present at finalization');
      assert.deepEqual(runLogs.at(-1).breakdown.groups.map(group=>[group.label,group.ms]),[['On device',14]]);
    }finally{tools.resetToolLog();}
    return {persistedGlobalTools:false,onDeviceMs:14};
  });
  await runAsync('Metrics: plan-only generation, structural edit and cancelled replacement stay distinct',async()=>{
    const metrics=load(path.join(base,'SelectorMetrics.ets')),st=load(path.join(base,'RunStages.ets'));
    reset();const c=page();
    const start=ask=>{c.prepareRequest(ask);c.runId++;c.beginOperation();c.resetRunMetrics();c.genStartTime=Date.now()-2000;};
    start('Make a log');
    const planCall=Object.assign(new ModelInvocation(),{purpose:'Plan of needs',model:'deepseek-flash'});
    Object.assign(planCall.usage,{inputTokens:123,cachedTokens:10,outputTokens:20});
    Object.assign(planCall.timings,{sentAt:100,endAt:450});
    c.recordSideInvocation(c.runId,planCall);
    c.questionWaitMs=1500;c.compiled=true;c.acceptRequest('Assembled');
    const first=runLogs.at(-1);
    assert.equal(first.writerCalls,0);assert.equal(first.modelCalls,1);assert.equal(first.breakdown.groups[0].label,'Planner');
    assert(first.elapsedMs>=500&&first.elapsedMs<1500);assert.equal(first.breakdown.route,'Assembled');
    start('Add search');
    const call=metrics.beginSelectorCall('typesafe','jev-latest','{}',c.activeOperation);
    Object.assign(call,{ms:441,finished:true,ok:true,requests:1,answered:2,inputTokens:1100,cacheHitTokens:0,outputTokens:2,estimatedUsd:0.0000462});
    c.stages=[new st.Stage('Rebuild layout',st.WHO_PHONE,14)];c.metricPreserved=true;c.acceptRequest('Structural edit');
    const edit=runLogs.at(-1);assert.equal(edit.writerCalls,0);assert.equal(edit.breakdown.writerOutput,0);
    assert.equal(edit.breakdown.preserved,true);assert.equal(edit.breakdown.route,'Structural edit');
    assert.deepEqual(edit.breakdown.groups.map(x=>[x.label,x.ms]),[['Selector',441],['On device',14]]);
    assert.equal(edit.modelCalls,1);assert.equal(edit.inputTokens,1100);assert.equal(edit.compiled,true);
    start('Cancelled change');c.generating=true;c.stopGeneration();
    assert.equal(runLogs.at(-1).compiled,false);assert.equal(runLogs.at(-1).breakdown.preserved,false);
    assert.deepEqual(c.metricHistory.map(x=>x.breakdown.route),['Assembled','Structural edit','Cancelled']);
    assert.equal(c.metricHistory[0].prompt,'Make a log');assert.equal(c.metricHistory[1].modelCalls,1);
    c.startNew();assert.deepEqual(c.metricHistory,[]);
    return {planningWriterCalls:first.writerCalls,selectorOnly:edit.selectorHttpRequests,historyIsolated:true};
  });
  // PR #70 review: a run that plans in the cloud and writes on the phone is priced, and named, per call.
  await runAsync('Generate metrics price a cloud plan in a run written on the phone, and call the run mixed',async()=>{
    reset();const c=page();
    await patched([[settings,'useLocalModel',()=>true],[settings,'getModel',()=>'vera-v2-qwen3.5-0.8b-base'],
      [settings,'getCloudModel',()=>'deepseek-flash'],[settings,'getBaseUrl',()=>'https://api.deepseek.com']],async()=>{
      c.prepareRequest('Mixed run');c.runId++;
      c.telemetry.pricing=new pricingMod.ModelPricing('https://api.deepseek.com','deepseek-flash',()=>Date.now(),()=>new pricingMod.ModelRates(0.02,0.15,0.6));
      assert.equal(c.telemetry.current.model,'vera-v2-qwen3.5-0.8b-base');assert.equal(c.telemetry.current.partial,false,'the phone\'s own turns cost nothing, which is known');
      for(const [label,model,location,input,cached,out] of [['Plan of needs','deepseek-flash','cloud',1000000,0,1000000],['Holes','vera-v2-qwen3.5-0.8b-base','local',5000,2000,300]]){
        const call=new ModelInvocation();call.purpose=label;call.model=model;call.location=location;call.outcome='ok';
        call.usage.inputTokens=input;call.usage.cachedTokens=cached;call.usage.outputTokens=out;c.recordSideInvocation(c.runId,call);
      }
      c.recordWriterInvocation(c.runId,conversationInvocation({inputTokens:4000,cacheHitTokens:1000,outputTokens:200,model:'vera-v2-qwen3.5-0.8b-base',onPhone:true}));
      c.finishMetrics(c.runId);
    });
    const rec=runLogs.at(-1);
    assert.equal(c.telemetry.current.model,'Mixed');assert.equal(c.telemetry.totals.model,'Mixed');
    assert.equal(c.telemetry.current.partial,false,'every call has a known cost');
    assert.ok(Math.abs(c.telemetry.current.estimatedUsd-0.75)<1e-9,'only the cloud plan is paid for: '+c.telemetry.current.estimatedUsd);
    assert.ok(Math.abs(rec.estimatedUsd-0.75)<1e-9,'and so is the saved record: '+rec.estimatedUsd);
    assert.equal(rec.inputTokens,1009000,'every token is still counted');
    assert.equal(rec.modelCalls,3,'the plan and section call count alongside the writer call');
    return {model:'Mixed',estimatedUsd:0.75,partial:false};
  });
  // PR #70 review: whatever wrote it, a change does not take a screen away unless the person allows it.
  await runAsync('Generate refinement by edits keeps every screen unless the person allows its removal',async()=>{
    const two=['import * as ui from "std/ui"','@jsonable class AppState { c_screen: string; count: number; }',
      'function init(): AppState { return {c_screen: "home", count: 0}; }',
      'function c_open_notes(state: AppState, value: number): AppState { return {c_screen: "notes", count: state.count}; }',
      'function c_open_home(state: AppState, value: number): AppState { return {c_screen: "home", count: state.count}; }',
      'function c_view_home(state: AppState): ui.View { return ui.Screen("home", [ui.Text("body", "Home"), ui.Button("primary", "Notes", "c_open_notes", 0, true)]); }',
      'function c_view_notes(state: AppState): ui.View { return ui.Screen("notes", [ui.Text("body", "Notes"), ui.Button("secondary", "Back", "c_open_home", 0, true)]); }',
      'function view(state: AppState): ui.View {','  let sections: ui.View[] = [];',
      '  if (state.c_screen === "notes") { sections.push(c_view_notes(state)); } else { sections.push(c_view_home(state)); }',
      '  return ui.AppTheme("clean", "", sections);','}'].join('\n');
    const one=read('tools/vera-harness/examples/visual-counter.vera');
    const out={};
    for(const [choice,kept] of [[0,false],[1,true]]){
      reset();const c=page();c.compiledSource=two;c.compiledVbc2=compiler.compileVeraSource(two).vbc2;c.prepareRequest('Rename the title');
      let dialogs=0,now=1000;
      c.getUIContext=()=>({getHostContext:()=>({filesDir:'/fixture'}),animateTo:(o,u)=>u(),getPromptAction:()=>({
        showToast(){},async showDialog(){dialogs++;now+=9000;return {index:choice};}})});
      await patched([[Date,'now',()=>now],[settings,'useLocalModel',()=>true],
        [side,'editProgram',async()=>{now+=400;return {source:one,vbc2:compiler.compileVeraSource(one).vbc2,edits:0,failed:'',cannot:''};}]],
        ()=>c.refineByEdits('Rename the title'));
      assert.equal(dialogs,1,'the person is asked once');
      if(kept){
        assert.equal(c.compiledSource,one,'an allowed removal is kept');
        assert.match(c.status,/^Changed in 0\.4 s/);
        assert.equal(runLogs.at(-1).elapsedMs,400);
      }else{
        assert.equal(c.compiledSource,two,'a refused removal leaves the program as it was');
        assert.match(c.status,/^Not changed: .*(Missing planned screen|AppTheme)/);
      }
      out[kept?'allowed':'refused']=c.status.slice(0,60);
    }
    // Waiting for permission is neither compiler time nor model time. Use a virtual 9 s dialog.
    {
      reset();const c=page();c.previousSource=two;c.compiledSource=two;c.compiledVbc2=compiler.compileVeraSource(two).vbc2;
      c.prepareRequest('Drop notes');c.runId++;c.genStartTime=Date.now();responses.push(one);
      let now=c.genStartTime;
      c.getUIContext=()=>({getHostContext:()=>({filesDir:'/fixture'}),animateTo:(o,u)=>u(),getPromptAction:()=>({
        async showDialog(){now+=9000;return {index:1};}})});
      await patched([[Date,'now',()=>now]],()=>c.runAttempt('Drop notes','',c.activeOperation));
      assert.equal(c.compiledSource,one.trim());
      assert.equal(c.runCompileMs(),0);
      assert.equal(c.metricHistory[0].elapsedMs,0);
      assert.equal(c.stages.find(s=>s.who==='You').ms,9000);
    }
    // A model that hands the program back as it was has not made the change: the next way is tried, and no "Changed".
    {
      reset();const c=page();c.compiledSource=one;c.compiledVbc2=compiler.compileVeraSource(one).vbc2;c.prepareRequest('Rename the title');
      await patched([[settings,'useLocalModel',()=>true],
        [side,'editProgram',async()=>({source:one,vbc2:compiler.compileVeraSource(one).vbc2,edits:1,failed:'',cannot:''})]],
        ()=>c.refineByEdits('Rename the title'));
      assert.match(c.status,/^Not changed: the program came back as it was/);
      out.unchanged=c.status;
    }
    return out;
  });
  await runAsync('Refinement rejections keep the preview and close each failed request once',async()=>{
    for(const method of ['refineByEdits','editSurface','makeWidgetAlone']){
      reset();const c=page();c.compiled=true;c.compiledSource=example;c.compiledVbc2=compiler.compileVeraSource(example).vbc2;
      const preview=c.previewController;c.makeWidget=method==='makeWidgetAlone';
      await c[method]('Change the title');
      assert.equal(c.generating,false);assert.equal(c.compiledSource,example);assert.equal(c.previewController,preview);
      assert.equal(c.metricHistory.length,1);assert.equal(c.metricHistory[0].breakdown.route,'Failed');
      assert.equal(c.metricHistory[0].compiled,false);assert.equal(c.metricRunId,-1);
      c.failRefinement(c.runId,Error('late duplicate'));
      assert.equal(c.metricHistory.length,1);
    }
    return {rejections:3};
  });
  await runAsync('Terminal failure does not count compilation twice',async()=>{
    reset();const c=page();c.prepareRequest('Retry');c.runId++;
    c.attempts=[{compileMs:93,genMs:250,attempt:1,failLayer:'compile'}];
    c.traceEnd('compile');c.finishMetrics(c.runId);
    assert.equal(c.metricHistory[0].breakdown.groups.find(g=>g.label==='On device').ms,93);
    return {onDevice:93};
  });
  await runAsync('Generate refinement counts its selector call once',async()=>{
    const metrics=load(path.join(base,'SelectorMetrics.ets'));
    reset();const c=page();c.compiledSource=example;
    await patched([
      [side,'askJev',async(body,operation)=>{
        const call=metrics.beginSelectorCall('local-experimental','fixture',body,operation);
        Object.assign(call,{ms:12,finished:true,ok:true,answered:1});
        return '{}';
      }],
      [side,'editProgram',async(_base,_ask,_history,host)=>{
        await host.askJev(JSON.stringify({questions:{part:{}}}));
        return {source:'',cannot:'Change unavailable'};
      }]
    ],()=>c.refineByEdits('Change the title'));
    assert.equal(c.status,'Change unavailable');
    const rec=runLogs.at(-1);
    assert.equal(rec.writerCalls,0);
    assert.equal(rec.breakdown.route,'Failed');
    assert.equal(rec.compiled,false);
    assert.equal(rec.localSelectorCalls,1);
    assert.equal(rec.modelCalls,1);
    return {writerCalls:0,localSelectorCalls:1,modelCalls:1};
  });
  await runAsync('Widget first candidate compiles with uniform settings',async()=>{
    reset();responses.push(example);const result=await buildWidget(skill+widget,'An editable amount log.',()=>{});
    assert.equal(result.error,'');assert.equal(result.attempts,1);assert.equal(result.source,example);assertUniform();
    return {attempts:1,thinking:requests[0].thinking.type,maxTokens:requests[0].max_tokens};
  });
  await runAsync('Widget all three compiler attempts use uniform settings',async()=>{
    reset();responses.push('function broken(','function broken(','function broken(');
    const result=await buildWidget(skill+widget,'An amount log.',()=>{});assert.equal(result.attempts,3);assert(result.error.length>0);assertUniform();
    return {attempts:3,terminalFailure:true};
  });
  const lookup={toolCalls:[{index:0,id:'lookup',type:'function',function:{name:'find_sdk_function',arguments:'{"need":"battery level"}'}}]};
  // The phone's function search has no index or model here: ready at once, and finding nothing.
  load(path.join(base,'VeraCapabilities.ets')).searchReady=async()=>{};
  load(path.join(base,'VeraSdkEmbeddingCache.ets')).findSdkFunctionByEmbedding=async()=>[];
  load(path.join(base,'VeraIntentEmbeddingCache.ets')).findIntentFunctionByEmbedding=async()=>[];
  await runAsync('Generate screen tool continuation retains uniform settings',async()=>{
    reset();responses.push(lookup,example);const c=page();await c.runAttempt('An editable amount log.','');
    assert.equal(c.compiled,true);assert.equal(requests.length,2);assertUniform();
    assert(requests[1].messages.some(m=>m.role==='tool'));return {requests:2,toolResultDelivered:true};
  });
  await runAsync('The log counts a dispatched follow-up even if no GenerateResult comes back',async()=>{
    reset();responses.push(lookup);
    const c=page();c.prepareRequest('Look up a function');c.runId++;
    await c.runAttempt('Look up a function',''); // the second mocked transport rejects: no second response
    assert.equal(requests.length,2);
    assert.equal(c.generating,false);
    assert.equal(c.metricHistory.length,1);
    const rec=c.metricHistory[0];
    assert.equal(rec.breakdown.route,'Failed');assert.equal(rec.writerCalls,2);assert.equal(rec.modelCalls,2);
    assert.equal(rec.breakdown.groups.find(g=>g.label==='Writer').calls,2);
    assert.equal(rec.breakdown.costKnown,false);
    return {dispatched:requests.length,writerCalls:rec.writerCalls};
  });
  await runAsync('Widget forced final tool round retains uniform settings',async()=>{
    reset();responses.push(lookup,lookup,lookup,lookup,example);
    const result=await buildWidget(skill+widget,'An editable amount log.',()=>{});assert.equal(result.error,'');assert.equal(result.attempts,1);
    assert.equal(requests.length,5);assertUniform();
    // The final round keeps the tools defined but not callable, and says why.
    const last=requests.at(-1);assert(Array.isArray(last.tools)&&last.tools.length>0);assert.equal(last.tool_choice,'none');
    assert(last.messages.at(-1).role==='user'&&/lookup budget is used up/.test(last.messages.at(-1).content));
    return {requests:5,finalToolChoice:'none'};
  });
  await runAsync('Cloud refinement transport preserves source and request',async()=>{
    const request=new codegen.GenerationRequest();request.systemPrompt=skill;request.previousSource=example;request.userPrompt='Change the amount to 30.';
    responses.push(example);const result=await deep.deepseek.run(request,()=>{});
    const sent=requests.at(-1).messages;
    assert.equal(sent[0].role,'system');assert.equal(sent[1].content,example);assert(sent[2].content.includes(request.userPrompt));
    assert.equal(result.finalAnswer,example);return {sourcePreserved:true};
  });
  await runAsync('Widget compile-repair workflow uses failed source and original goal',async()=>{
    requests.length=0;responses.push('function broken(',example);
    const result=await buildWidget(skill+widget,'A log with an editable amount.',()=>{});
    assert.equal(result.error,'');assert.equal(result.attempts,2);assert(result.vbc2.startsWith('["VBC2"'));assertUniform();
    const repair=requests[1].messages;
    assert.equal(repair[1].content,'function broken(');assert(repair[2].content.includes('A log with an editable amount.'));assert(repair[2].content.includes(compilerError('function broken(')));
    assert(repair[2].content.includes('<<<<<<< SEARCH')&&repair[2].content.includes('>>>>>>> REPLACE'),'Repair asks for edits');
    return {attempts:result.attempts,failedSourceReplayed:true};
  });
  await runAsync('Truncated widget generation repairs a complete replacement',async()=>{
    requests.length=0;responses.push({content:'function incomplete(',finish:'length'},example);
    const result=await buildWidget(skill+widget,'An editable amount log.',()=>{});
    assert.equal(result.error,'');assert.equal(result.attempts,2);assertUniform();
    const repair=requests[1].messages.at(-1).content;
    assert(/cut off|truncat/i.test(repair));assert(repair.includes('An editable amount log.'));
    return {attempts:2,truncationFeedback:true};
  });
  // A compile error one edit away from the prompt example, and the edit that fixes it.
  const exampleLine=example.split('\n').find(l=>l.includes('ui.numberToString('));
  const brokenExample=example.replace(exampleLine,exampleLine.replace('ui.numberToString(','ui.numberToStrin('));
  // Copied without its indentation, as the model often does: matched in place.
  const fixEdit='<<<<<<< SEARCH\n'+exampleLine.replace('ui.numberToString(','ui.numberToStrin(').trim()+'\n=======\n'+exampleLine.trim()+'\n>>>>>>> REPLACE';
  await runAsync('Widget repair by edit applies SEARCH/REPLACE to the failed source',async()=>{
    requests.length=0;responses.push(brokenExample,fixEdit);
    const result=await buildWidget(skill+widget,'A log with an editable amount.',()=>{});
    assert.equal(result.error,'');assert.equal(result.attempts,2);assert.equal(result.source,example.trim());assertUniform();
    assert.equal(requests[1].messages[1].content,brokenExample);assert(requests[1].messages.at(-1).content.includes('<<<<<<< SEARCH'));
    assert(requests[1].messages.at(-1).content.includes(' | '+exampleLine.replace('ui.numberToString(','ui.numberToStrin(')),'Diagnostic quotes its source line');
    assert(!/Return a complete replacement of the program above/.test(requests[1].messages.at(-1).content),'Edit repair is not wrapped as a rewrite');
    assert(Array.isArray(requests[1].tools)&&requests[1].tools.length>0&&requests[1].tool_choice==='none','Edit repair keeps tools defined but not callable');
    assert.notEqual(requests[0].tool_choice,'none');
    return {attempts:2,editApplied:true};
  });
  await runAsync('Widget edit that does not apply falls back to a full rewrite of the same failed source',async()=>{
    requests.length=0;responses.push(brokenExample,'<<<<<<< SEARCH\nlet nothing = 1\n=======\nlet nothing = 2\n>>>>>>> REPLACE',example);
    const result=await buildWidget(skill+widget,'A log with an editable amount.',()=>{});
    assert.equal(result.error,'');assert.equal(result.attempts,3);assert.equal(result.stats[1].verdict,'edit not applied');
    const last=requests[2].messages;assert.equal(last[1].content,brokenExample);
    assert(/complete replacement/i.test(last.at(-1).content)&&!last.at(-1).content.includes('<<<<<<< SEARCH'));
    return {attempts:3,fallback:'rewrite'};
  });
  await runAsync('Truncated widget repair is a rewrite, not an edit',async()=>{
    requests.length=0;responses.push({content:'function incomplete(',finish:'length'},example);
    await buildWidget(skill+widget,'An editable amount log.',()=>{});
    const repair=requests[1].messages.at(-1).content;assert(!repair.includes('<<<<<<< SEARCH'));assert(/complete replacement/i.test(repair));
    return {rewrite:true};
  });
  await runAsync('Generate screen repair by edit, then rewrite when an edit does not apply',async()=>{
    reset();responses.push(brokenExample,fixEdit);let c=page();await c.runAttempt('An editable amount log.','');
    assert.equal(c.compiled,true);assert.equal(c.attempt,2);assert.equal(c.compiledSource,example.trim());
    assert(requests[1].messages.at(-1).content.includes('<<<<<<< SEARCH'));
    reset();responses.push(brokenExample,'<<<<<<< SEARCH\nnot in it\n=======\nx\n>>>>>>> REPLACE',example);c=page();await c.runAttempt('An editable amount log.','');
    assert.equal(c.compiled,true);assert.equal(c.attempt,3);assert.equal(c.attempts[1].failLayer,'edit');
    assert.equal(requests[2].messages[1].content,brokenExample);assert(/complete replacement/i.test(requests[2].messages.at(-1).content));
    return {editAttempts:2,fallbackAttempts:3};
  });
  for(const [stage,diagnostic] of [
    ['compile','2:3 E2028 arithmetic operands must have identical types'],
    ['runtime','2:3 R0001 The program compiled, but stopped when the program starts: division by zero'],
    ['play','2:1 P0011 The program plays, but the player "player" hardly moves with the stick held']
  ]){
    for(const byEdit of [true,false]){
      run('Repair prompt: '+stage+' validation, '+(byEdit?'edits':'replacement'),()=>{
        const goal='Preserve the requested behavior.';
        const src='function init(): number {\n  return 0;\n}';
        const prompt=repairMod.repairPrompt(goal,diagnostic,byEdit,src);
        const expectedQuote=diagnostic+'\n    1 | function init(): number {\n    2 |   return 0;\n'+
          (stage==='play'?'        ^':'          ^');
        assert(prompt.startsWith(goal+'\n\nThe program above is your previous attempt and it failed validation:\n'+expectedQuote+'\n\n'));
        assert(prompt.includes('Repair the failed source against these diagnostics. Preserve requested behavior and compatible state field names and types.'));
        if(byEdit){
          assert(prompt.includes('Answer with edits only, not the whole program.'));
          for(const mark of ['<<<<<<< SEARCH','=======','>>>>>>> REPLACE'])assert(prompt.includes(mark));
          assert(!prompt.includes('Return the complete replacement program'));
        }else{
          assert(prompt.includes('Return the complete replacement program as source only, not a patch or continuation.'));
          assert(!prompt.includes('<<<<<<< SEARCH'));
          assert(prompt.includes('If output was truncated, shorten optional content while preserving required behavior.'));
        }
        return {stage,format:byEdit?'edits':'replacement',diagnosticPreserved:true};
      });
    }
  }
  run('Repair diagnostics quote the line they point at, with a caret under the column',()=>{
    const src='let a = 1\nlet b = "x"\nlet c = a + b';
    const diagnostic='3:13 E2028 arithmetic operands must have identical types\nnot a located diagnostic';
    const expectedQuote='3:13 E2028 arithmetic operands must have identical types\n    2 | let b = "x"\n    3 | let c = a + b\n'+
      ' '.repeat(20)+'^\nnot a located diagnostic';
    const head='Goal.\n\nThe program above is your previous attempt and it failed validation:\n';
    assert(repairMod.repairPrompt('Goal.',diagnostic,true,src).startsWith(head+expectedQuote+'\n\n'));
    assert(repairMod.repairPrompt('Goal.','1:1 E1001 x',true,'bad line').startsWith(head+'1:1 E1001 x\n    1 | bad line\n        ^\n\n'));
    assert(repairMod.repairPrompt('Goal.','1:1 E1 x',true,'').startsWith(head+'1:1 E1 x\n\n'));
    return {quoted:true};
  });
  run('applyRepair: indentation-tolerant, unique matches only, fences and whole programs',()=>{
    const src='function a(): number {\n  return 1;\n}\nfunction b(): number {\n  return 1;\n}';
    const ok=repairMod.applyRepair(src,'```\n<<<<<<< SEARCH\nfunction b(): number {\nreturn 1;\n=======\nfunction b(): number {\n  return 2;\n>>>>>>> REPLACE\n```');
    assert.equal(ok.source,'function a(): number {\n  return 1;\n}\nfunction b(): number {\n  return 2;\n}');assert.equal(ok.edits,1);
    const ambiguous=repairMod.applyRepair(src,'<<<<<<< SEARCH\n  return 1;\n=======\n  return 3;\n>>>>>>> REPLACE');
    assert.equal(ambiguous.source,'');assert(/exactly once/.test(ambiguous.error));
    const open=repairMod.applyRepair(src,'<<<<<<< SEARCH\nfunction a(): number {\n=======\nx');assert.equal(open.source,'');assert(/not closed/.test(open.error));
    const whole=repairMod.applyRepair(src,'```vera\nfunction c(): number { return 0; }\n```');assert.equal(whole.source,'function c(): number { return 0; }');assert.equal(whole.edits,0);
    return {cases:4};
  });
  await runAsync('One round of tool calls runs together and answers in call order',async()=>{
    reset();
    const two={toolCalls:[{index:0,id:'first',type:'function',function:{name:'find_sdk_function',arguments:'{"need":"battery level"}'}},{index:1,id:'second',type:'function',function:{name:'find_intent_function',arguments:'{"need":"open maps"}'}}]};
    responses.push(two,example);const c=page();await c.runAttempt('An editable amount log.','');
    assert.equal(c.compiled,true);const tools=requests[1].messages.filter(m=>m.role==='tool').map(m=>m.tool_call_id);
    assert.deepEqual(tools,['first','second']);
    const engine=read('entry/src/main/ets/vera/harness/ToolLoop.ets','entry/src/main/ets/vera/harness/ChatHarness.ets');assert(/Promise\.all\(pending\)/.test(engine));
    return {order:tools};
  });
  await runAsync('Chat propose_widget prompt and description handoff',async()=>{
    reset();const description='Use a calm soft theme with a violet accent. Split a bill of 187.40 with a 12% tip among four people; show currency and editable inputs. Show the verified image https://example.com/verified.jpg.';
    const proposal=load(path.join(base,'harness/tools/ProposeWidgetTool.ets')),proposals=[];
    const tool=new proposal.ProposeWidgetTool(p=>{proposals.push(p);const out=new proposal.WidgetProposalOutcome();out.accepted=true;out.result='queued';return out});
    responses.push({toolCalls:[{index:0,id:'widget',type:'function',function:{name:'propose_widget',arguments:JSON.stringify({request:'Split a bill of 187.40 with a 12% tip among four people.',description,mode:'create'})}}]});
    let streamed='';const result=await new chatHarnessMod.ChatHarness(newGateway(),tool).run([{role:'user',text:'Split 187.40 plus 12% tip among four people.'}],text=>{streamed=text},()=>{},new (load(path.join(base,'VeraChatStats.ets')).ReplyStats)());
    assert.equal(result,'');assert.equal(streamed,'');assert.equal(proposals.length,1);assert.equal(proposals[0].description,description);assert.equal(proposals[0].mode,'create');
    const request=requests.at(-1),sent=request.messages[0].content;
    assert(/visual preferences|visual direction|style preferences/i.test(sent));assert.equal(request.thinking.type,'disabled');assert.equal(request.max_tokens,4096);
    const declared=request.tools.find(t=>t.function&&t.function.name==='propose_widget');assert(declared);assert(/Propose one widget/.test(declared.function.description));assert.equal(request.tool_choice,undefined,'tools use auto choice');
    return {toolOnlyProposal:true,descriptionExact:true};
  });
  const revision=cp.execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
  const scope=['entry/src/main/resources/rawfile/vera-skill.txt','entry/src/main/resources/rawfile/vera-widget.txt','entry/src/main/ets/vera/VeraChat.ets','entry/src/main/ets/vera/harness/ToolLoop.ets','entry/src/main/ets/vera/harness/ChatHarness.ets','entry/src/main/ets/vera/harness/tools/ProposeWidgetTool.ets','entry/src/main/ets/pages/GeneratePage.ets','docs/prompt-evaluation.md'];
  const hashes=Object.fromEntries(scope.map(p=>[p,crypto.createHash('sha256').update(read(p)).digest('hex')]));
  const diff=cp.execFileSync('git',['diff','HEAD','--',...scope],{cwd:root,encoding:'utf8'});
  const report={revision,harness_sha256:crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),source_sha256:hashes,uncommitted_diff_sha256:crypto.createHash('sha256').update(diff).digest('hex'),command:'node '+__filename+' '+root+(output?' '+output:''),inputs:'Checked-in prompt assets and deterministic mocked HTTP replies. Actual application compiler, VM, UI decoder and prompt transport execute on host.',expected:'All prompt and generation workflow checks PASS; DeepSeek application generation uses enabled reasoning and 32768 output tokens on every attempt.',observed:checks.some(c=>c.status==='FAIL')?'FAIL':'PASS',checks,limits:['HTTP and native imports are mocked. No real model or HarmonyOS device run. Generate screen methods execute from actual source with UI bookkeeping mocked. TypeScript transpilation is not an ArkTS SDK build.']};
  writeReport(output,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));process.exitCode=report.observed==='PASS'?0:1;
})().catch(e=>{console.error(e);process.exitCode=1});
