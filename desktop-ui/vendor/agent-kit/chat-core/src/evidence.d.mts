export type EvidenceState='pending'|'working'|'ready'|'failed';
export interface Evidence {id:string;label:string;state:EvidenceState;detail?:string}
export function createEvidence(labels:string[]):Evidence[];
export function updateEvidence(items:Evidence[],event:{id:string;state:EvidenceState;detail?:string}):Evidence[];
export function evidenceSummary(items:Evidence[]):{total:number;ready:number;failed:number;pending:number};
