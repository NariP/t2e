import { useText } from "@/features/organizations/language";
import { escapeAction } from "@/lib/stopping";
import { useAutoGrow } from "@/lib/use-auto-grow";
import { useHeldSubmit } from "@/lib/use-held-submit";
import type { Session } from "@/lib/workspace";
import { ArrowUp, Plus, Square } from "lucide-react";
import type { ComponentProps, KeyboardEvent, ReactNode, RefObject } from "react";
import { BotTierButton } from "./bot-tier-button";
import type { useComposerAttachments } from "./composer-attachments";
import { ComposerTools } from "./composer-tools";
import { ContextIndicator } from "./context-indicator";
import type { useFollowupComposer } from "./followup-composer";
import { FollowupControls } from "./followup-controls";
import { ModelSettings } from "./model-settings";
import { PermissionControl } from "./permission-control";
import { ProviderProfileSelect } from "./provider-profile-select";
import type { useSlashLauncher } from "./slash-launcher";
import { TagHighlights } from "./tag-highlights";
import { Button } from "./ui/button";
import { Textarea } from "./ui/input";
import { VoiceInput } from "./voice-input";

type Tools = {
  attachmentOnly?: boolean;
  attachmentDisabled?: boolean;
  permission?: ComponentProps<typeof PermissionControl>;
  runner: ComponentProps<typeof ProviderProfileSelect> | { control: ReactNode };
  context?: Session;
  model: ComponentProps<typeof ModelSettings> | { tier: ComponentProps<typeof BotTierButton> };
  voice: Pick<ComponentProps<typeof VoiceInput>, "scope" | "onActiveChange" | "disabled">;
};

type Actions = {
  running: boolean;
  busy: boolean;
  sendDisabled?: boolean;
  sendLabel: string;
  stopDisabled?: boolean;
  stopping?: boolean;
  lastSent?: string;
  stopFill?: string;
  className?: string;
  onStop: () => void;
};

type Props = {
  formRef: RefObject<HTMLFormElement | null>;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  className: string;
  toolbarClass: string;
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  deferSend?: (form: HTMLFormElement) => void;
  voiceActive: boolean;
  readOnly?: boolean;
  modifiedEnter?: boolean;
  ignoreDrop?: boolean;
  editor: ReturnType<typeof useFollowupComposer>;
  attachment: ReturnType<typeof useComposerAttachments>;
  slash?: Pick<ReturnType<typeof useSlashLauncher>, "menu" | "inputProps" | "onKeyDown" | "tags">;
  header?: ReactNode;
  beforeFiles?: ReactNode;
  afterFiles?: ReactNode;
  tools: Tools;
  actions: Actions;
};

function SendAction({
  actions,
  hasDraft,
  blocked,
  onStop,
}: { actions: Actions; hasDraft: boolean; blocked: boolean; onStop: () => void }) {
  const t = useText();
  if (actions.running && hasDraft) return <FollowupControls disabled={blocked} />;
  if (actions.running)
    return (
      <Button
        type="button"
        size="icon"
        data-icon-primary=""
        className={actions.className}
        disabled={actions.stopDisabled || actions.stopping}
        aria-label={t("Stop", "작업 중단")}
        title={t("Stop (Esc)", "중단 (Esc)")}
        onClick={onStop}
      >
        <Square fill={actions.stopFill ?? "none"} />
      </Button>
    );
  return (
    <Button
      type="submit"
      size="icon"
      data-icon-primary=""
      className={actions.className}
      aria-label={actions.sendLabel}
      disabled={blocked || !hasDraft || actions.sendDisabled}
    >
      <ArrowUp />
    </Button>
  );
}

function ToolRow({ tools, pick }: { tools: Tools; pick: () => void }) {
  const t = useText();
  return (
    <>
      {tools.attachmentOnly ? (
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          className="composer-tools-trigger"
          aria-label={t("Attach files", "파일 첨부")}
          disabled={tools.attachmentDisabled}
          onClick={pick}
        >
          <Plus />
        </Button>
      ) : (
        <ComposerTools onAttach={pick} />
      )}
      {tools.permission && <PermissionControl {...tools.permission} />}
      {"control" in tools.runner ? (
        tools.runner.control
      ) : (
        <ProviderProfileSelect {...tools.runner} />
      )}
      <fieldset
        data-block="div"
        className="composer-model-group"
        aria-label={t("Context and model", "컨텍스트와 모델")}
      >
        <ContextIndicator session={tools.context} />
        {"tier" in tools.model ? (
          <BotTierButton {...tools.model.tier} />
        ) : (
          <ModelSettings compact {...tools.model} />
        )}
      </fieldset>
    </>
  );
}

export function ChatComposer({
  editor,
  attachment,
  slash,
  actions,
  tools,
  value,
  inputRef,
  afterFiles,
  beforeFiles,
  className,
  deferSend,
  formRef,
  header,
  ignoreDrop,
  label,
  modifiedEnter,
  onChange,
  onSend,
  placeholder,
  readOnly,
  toolbarClass,
  voiceActive,
}: Props) {
  const draft = editor.value ?? value;
  useAutoGrow(inputRef, draft);
  const hasDraft = !!value.trim() || attachment.files.length > 0;
  const blocked = !!readOnly || voiceActive || actions.busy || attachment.loading;
  const holdSubmit = useHeldSubmit(actions.busy, value);
  const canDrop = !editor.editing && !ignoreDrop && !readOnly;
  function submit(form: HTMLFormElement) {
    if (voiceActive || readOnly) return;
    if (editor.editing) return void editor.save();
    if (!hasDraft) return;
    if (blocked) {
      if (!attachment.loading) holdSubmit(form);
      return;
    }
    if (!actions.running && deferSend) return deferSend(form);
    onSend();
  }
  function stop() {
    if (actions.stopDisabled || actions.stopping) return;
    if (!hasDraft && actions.lastSent) onChange(actions.lastSent);
    actions.onStop();
  }
  function onEscape(event: KeyboardEvent<HTMLTextAreaElement>) {
    const action = escapeAction({
      composing: false,
      menuOpen: false,
      editing: editor.editing,
      running: actions.running,
    });
    if (action === "ignore" || action === "menu") return;
    event.preventDefault();
    if (action === "cancelEdit") editor.cancel();
    else stop();
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!editor.editing && slash?.onKeyDown(event)) return;
    if (event.key === "Escape") return onEscape(event);
    const sendKey = modifiedEnter ? event.metaKey || event.ctrlKey : !event.shiftKey;
    if (event.key !== "Enter" || !sendKey) return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }
  return (
    <form
      ref={formRef}
      data-slot="chat-composer"
      className={`${className} ${attachment.dragging ? "attachment-dragging" : ""}`}
      {...(canDrop ? attachment.events : {})}
      onSubmit={(e) => {
        e.preventDefault();
        submit(e.currentTarget);
      }}
    >
      {header}
      {editor.editing ? (
        editor.header
      ) : (
        <>
          {beforeFiles}
          {attachment.picker}
          {attachment.preview}
          {slash?.menu}
          {afterFiles}
        </>
      )}
      <TagHighlights
        input={inputRef}
        value={draft}
        ranges={editor.editing ? [] : (slash?.tags ?? [])}
      />
      <Textarea
        bare
        ref={inputRef}
        {...slash?.inputProps}
        aria-label={label}
        placeholder={placeholder}
        value={draft}
        disabled={readOnly || editor.busy || voiceActive}
        maxLength={editor.editing ? 50000 : undefined}
        enterKeyHint={modifiedEnter ? "enter" : undefined}
        onChange={(e) => {
          if (editor.editing) editor.change(e.target.value);
          else onChange(e.target.value);
        }}
        onKeyDown={onKeyDown}
      />
      {editor.editing ? (
        editor.actions
      ) : (
        <div className={`${toolbarClass} compact-composebar`}>
          <ToolRow tools={tools} pick={attachment.pick} />
          <VoiceInput {...tools.voice} value={value} onChange={onChange} />
          <SendAction actions={actions} blocked={blocked} hasDraft={hasDraft} onStop={stop} />
        </div>
      )}
    </form>
  );
}
