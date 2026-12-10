export function readPartialObject(raw:string, options?:{maxChars?:number;maxItems?:number;maxDepth?:number}):Record<string,unknown>;
export function parseStructured(text:string, options?:{maxChars?:number}):Record<string,unknown>|null;
