import Std

namespace AccountSelection

def checked (allowed : List Nat) (key : Nat) : Option { k // k ∈ allowed } :=
  if h : key ∈ allowed then some ⟨key, h⟩ else none

def unique (allowed : List Nat) : Option { k // k ∈ allowed } :=
  match allowed with
  | [key] => some ⟨key, by simp⟩
  | _ => none

def selectKey (allowed : List Nat) (explicit preferred : Option Nat) :
    Option { k // k ∈ allowed } :=
  match explicit with
  | some key => checked allowed key
  | none =>
    match preferred.bind (checked allowed) with
    | some key => some key
    | none => unique allowed

def result (allowed : List Nat) (explicit preferred : Option Nat) : Option Nat :=
  (selectKey allowed explicit preferred).map Subtype.val

theorem selected_is_allowed (allowed : List Nat) (explicit preferred : Option Nat)
    (key : Nat) (h : result allowed explicit preferred = some key) : key ∈ allowed := by
  unfold result at h
  cases selected : selectKey allowed explicit preferred with
  | none => simp [selected] at h
  | some value =>
    have same : value.val = key := by simpa [selected] using h
    exact same ▸ value.property

end AccountSelection
