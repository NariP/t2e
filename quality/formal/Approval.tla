------------------------- MODULE Approval -------------------------
EXTENDS Naturals
CONSTANT Requests
VARIABLES status, allowed, approved, sends
vars == <<status, allowed, approved, sends>>
Init == /\ status = [r \in Requests |-> "pending"]
        /\ allowed = [r \in Requests |-> TRUE]
        /\ approved = [r \in Requests |-> FALSE]
        /\ sends = [r \in Requests |-> 0]
Approve(r) == /\ status[r] = "pending"
              /\ allowed[r]
              /\ status' = [status EXCEPT ![r] = "ready"]
              /\ approved' = [approved EXCEPT ![r] = TRUE]
              /\ UNCHANGED <<allowed, sends>>
Reject(r) == /\ status[r] \in {"pending","ready"}
             /\ status' = [status EXCEPT ![r] = "cancelled"]
             /\ UNCHANGED <<allowed, approved, sends>>
Revoke(r) == /\ allowed[r]
             /\ allowed' = [allowed EXCEPT ![r] = FALSE]
             /\ UNCHANGED <<status, approved, sends>>
Submit(r) == /\ status[r] = "ready" /\ allowed[r]
             /\ status' = [status EXCEPT ![r] = "submitted"]
             /\ sends' = [sends EXCEPT ![r] = @ + 1]
             /\ UNCHANGED <<allowed, approved>>
Finish(r) == /\ status[r] = "submitted"
             /\ status' = [status EXCEPT ![r] = "done"]
             /\ UNCHANGED <<allowed, approved, sends>>
Interrupt(r) == /\ status[r] = "submitted"
                /\ status' = [status EXCEPT ![r] = "uncertain"]
                /\ UNCHANGED <<allowed, approved, sends>>
Replay(r) == /\ status[r] \in {"done","uncertain","cancelled"}
             /\ UNCHANGED vars
Next == \E r \in Requests : Approve(r) \/ Reject(r) \/ Revoke(r) \/ Submit(r) \/ Finish(r) \/ Interrupt(r) \/ Replay(r)
Spec == Init /\ [][Next]_vars
AtMostOnce == \A r \in Requests : sends[r] \in 0..1
Authorization == \A r \in Requests : sends[r] = 1 => approved[r]
CancelledUnsent == \A r \in Requests : status[r] = "cancelled" => sends[r] = 0
=============================================================================
