//! Durable job states. The host supplies transactional storage, adapters and notification delivery.
use serde::{Serialize,Deserialize};
use serde_json::Value;
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq)]
#[serde(rename_all="snake_case")]
pub enum State { Queued, Running, Waiting, Succeeded, Failed, Uncertain, Cancelled }
#[derive(Clone,Debug,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct Job {
 pub id:String,pub scope:String,pub kind:String,pub payload:Value,pub fingerprint:String,
 pub state:State,pub dependencies:Vec<String>,pub revision:u64,pub next_at:i64,pub lease_until:i64,
 pub result:Option<Value>,pub notification_id:String,pub notified:bool,
}
impl Job {
 pub fn terminal(&self)->bool{matches!(self.state,State::Succeeded|State::Failed|State::Uncertain|State::Cancelled)}
}
pub trait Store {
 fn list(&self)->Result<Vec<Job>,String>;
 /// Compare-and-swap must be durable before returning. None means insert only if absent.
 fn put(&self,job:&Job,expected_revision:Option<u64>)->Result<(),String>;
}
pub fn enqueue(store:&dyn Store,job:Job)->Result<Job,String>{
 if job.id.is_empty()||job.scope.is_empty()||job.notification_id.is_empty()||job.dependencies.contains(&job.id){return Err("invalid_job".into())}
 let rows=store.list()?;
 if let Some(old)=rows.iter().find(|j|j.id==job.id){return if old.scope==job.scope&&old.kind==job.kind&&old.fingerprint==job.fingerprint {Ok(old.clone())}else{Err("request_conflict".into())};}
 if job.dependencies.iter().any(|id|!rows.iter().any(|j|&j.id==id&&j.scope==job.scope)){return Err("dependency_missing".into())}
 store.put(&job,None)?;Ok(job)
}
pub fn claim(store:&dyn Store,now:i64,lease_ms:i64)->Result<Option<Job>,String>{
 let rows=store.list()?;
 for j in &rows {
  if j.state==State::Running&&j.lease_until<=now {let mut next=j.clone();next.state=State::Uncertain;next.result=Some(serde_json::json!({"reason":"execution_interrupted","retry":"reconcile_first"}));next.revision+=1;let _=store.put(&next,Some(j.revision));continue;}
  if !matches!(j.state,State::Queued|State::Waiting)||j.next_at>now{continue;}
  if j.dependencies.iter().any(|id|rows.iter().any(|d|&d.id==id&&matches!(d.state,State::Failed|State::Uncertain|State::Cancelled))){let mut next=j.clone();next.state=State::Failed;next.result=Some(serde_json::json!({"reason":"dependency_not_completed"}));next.revision+=1;let _=store.put(&next,Some(j.revision));continue;}
  if !j.dependencies.iter().all(|id|rows.iter().any(|d|&d.id==id&&d.state==State::Succeeded)){continue;}
  let mut next=j.clone();next.state=State::Running;next.lease_until=now+lease_ms;next.revision+=1;
  if store.put(&next,Some(j.revision)).is_ok(){return Ok(Some(next));}
 }
 Ok(None)
}
/// Extends the lease of a job the caller is still running. A stale or finished record is refused.
pub fn renew(store:&dyn Store,held:&Job,lease_until:i64)->Result<Job,String>{
 if held.state!=State::Running{return Err("not_running".into())}
 let mut next=held.clone();next.lease_until=lease_until;next.revision+=1;store.put(&next,Some(held.revision))?;Ok(next)
}
pub fn finish(store:&dyn Store,claimed:&Job,state:State,result:Value,next_at:i64)->Result<(),String>{
 let mut next=claimed.clone();next.state=state;next.result=Some(result);next.next_at=next_at;next.lease_until=0;next.revision+=1;store.put(&next,Some(claimed.revision))
}
pub fn acknowledge(store:&dyn Store,job:&Job)->Result<(),String>{let mut next=job.clone();next.notified=true;next.revision+=1;store.put(&next,Some(job.revision))}

#[cfg(test)] mod tests {
 use super::*;use std::sync::Mutex;
 #[derive(Default)]struct DiskLike(Mutex<String>);
 impl Store for DiskLike {fn list(&self)->Result<Vec<Job>,String>{Ok(serde_json::from_str(&self.0.lock().unwrap()).unwrap_or_default())}fn put(&self,j:&Job,r:Option<u64>)->Result<(),String>{let mut s=self.0.lock().unwrap();let mut rows:Vec<Job>=serde_json::from_str(&s).unwrap_or_default();let old=rows.iter().find(|v|v.id==j.id);if old.map(|v|v.revision)!=r{return Err("conflict".into())}rows.retain(|v|v.id!=j.id);rows.push(j.clone());*s=serde_json::to_string(&rows).unwrap();Ok(())}}
 fn job(id:&str)->Job{Job{id:id.into(),scope:"chat-a".into(),kind:"generate".into(),payload:Value::Null,fingerprint:id.into(),state:State::Queued,dependencies:vec![],revision:0,next_at:0,lease_until:0,result:None,notification_id:format!("notice-{id}"),notified:false}}
 #[test]fn waiting_does_not_block_independent_work_and_survives_restart(){let s=DiskLike::default();enqueue(&s,job("a")).unwrap();enqueue(&s,job("b")).unwrap();let a=claim(&s,1,100).unwrap().unwrap();finish(&s,&a,State::Waiting,Value::Null,1000).unwrap();let restored=DiskLike(Mutex::new(s.0.lock().unwrap().clone()));assert_eq!(claim(&restored,2,100).unwrap().unwrap().id,"b");assert!(claim(&restored,3,100).unwrap().is_none());}
 #[test]fn interrupted_write_is_not_replayed_and_notice_waits_for_ack(){let s=DiskLike::default();enqueue(&s,job("a")).unwrap();claim(&s,1,10).unwrap();assert!(claim(&s,12,10).unwrap().is_none());let j=&s.list().unwrap()[0];assert_eq!(j.state,State::Uncertain);assert!(!j.notified);acknowledge(&s,j).unwrap();assert!(s.list().unwrap()[0].notified);}
 #[test]fn a_live_run_extends_its_lease_and_finishes_from_the_renewed_record(){let s=DiskLike::default();enqueue(&s,job("a")).unwrap();let held=claim(&s,1,10).unwrap().unwrap();assert!(renew(&s,&job("a"),50).is_err());let renewed=renew(&s,&held,50).unwrap();assert_eq!(renewed.lease_until,50);assert!(claim(&s,20,10).unwrap().is_none());assert_eq!(s.list().unwrap()[0].state,State::Running);assert!(finish(&s,&held,State::Succeeded,Value::Null,0).is_err());finish(&s,&renewed,State::Succeeded,Value::Null,0).unwrap();assert!(renew(&s,&renewed,90).is_err());}
 #[test]fn duplicate_and_dependencies_are_bounded(){let s=DiskLike::default();enqueue(&s,job("a")).unwrap();enqueue(&s,job("a")).unwrap();assert_eq!(s.list().unwrap().len(),1);let mut bad=job("a");bad.fingerprint="other".into();assert!(enqueue(&s,bad).is_err());let mut b=job("b");b.dependencies=vec!["a".into()];enqueue(&s,b).unwrap();let a=claim(&s,0,10).unwrap().unwrap();assert!(claim(&s,1,10).unwrap().is_none());finish(&s,&a,State::Succeeded,Value::Null,0).unwrap();assert_eq!(claim(&s,2,10).unwrap().unwrap().id,"b");}
}
