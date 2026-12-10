import { invoke } from "@tauri-apps/api/core";
import type { ArtifactReply } from "../artifacts/chat";
import type { Destination } from "./Pet";

const waiting = new Map<string, ArtifactReply>();
export function waitingReply(thread: string) {
  return waiting.get(thread) ?? null;
}
export function trackReply(thread: string, reply: ArtifactReply | null) {
  const active = Boolean(reply && (reply.run || reply.keys || reply.choices));
  const previous = waiting.has(thread);
  if (active && reply) waiting.set(thread, reply);
  else waiting.delete(thread);
  if (previous !== active) void invoke("pet_track", { thread, active }).catch(() => {});
}
let destination: Destination | null = null;
export function requestPetDestination(value: Destination) {
  destination = value;
  window.location.hash = "workspace";
  window.dispatchEvent(new Event("t2e:pet-destination"));
}
export function takePetDestination() {
  const value = destination;
  destination = null;
  return value;
}
