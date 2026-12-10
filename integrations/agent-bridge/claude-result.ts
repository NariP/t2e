interface ClaudeResultMessage {
  type?: string;
  is_error?: boolean;
  subtype?: string;
  errors?: unknown;
  user_message_uuids?: string[];
  user_message_uuid?: string;
}
interface InputState {
  initialInputId: string;
  latestInputId: string;
  awaiting: Set<string>;
  submitted: Set<string>;
}
export function isSupersededClaudeResult(message: ClaudeResultMessage, {initialInputId, latestInputId, awaiting, submitted}: InputState): boolean {
 if(message.type!=="result"||!message.is_error||message.subtype!=="error_during_execution")return false;
 const errors=message.errors;
 if(!Array.isArray(errors)||!errors.length||!errors.every(e=>typeof e==='string'&&/^\[ede_diagnostic\] result_type=user last_content_type=n\/a stop_reason=(null|tool_use)$/.test(e)))return false;
 const ids=(message.user_message_uuids||[message.user_message_uuid]).filter((id): id is string => !!id);
 if(ids.length&&!ids.some(id=>submitted.has(id)))return true;
 if(latestInputId===initialInputId||ids.includes(latestInputId))return false;
 return awaiting.has(latestInputId)||ids.some(id=>submitted.has(id));
}
