import * as family from './family-budget';
import * as topic from './topic45';
import * as recovery from './recuperacion-fdp26';
let selected:i32=0;
export function init(program:i32):void { selected=program; if(program>=300)recovery.init(program);else if(program>=100)topic.init(program);else family.init(program); }
export function allocInput(length:i32):usize { return selected>=300?recovery.allocInput(length):selected>=100?topic.allocInput(length):family.allocInput(length); }
export function submit(length:i32):void { if(selected>=300)recovery.submit(length);else if(selected>=100)topic.submit(length);else family.submit(length); }
export function resultPointer():usize { return selected>=300?recovery.resultPointer():selected>=100?topic.resultPointer():family.resultPointer(); }
export function resultLength():i32 { return selected>=300?recovery.resultLength():selected>=100?topic.resultLength():family.resultLength(); }
