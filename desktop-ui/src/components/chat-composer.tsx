import { useText } from "@/features/organizations/language";
import type { useComposerSession } from "@/lib/composer-session";
import { readDraft, saveDraft, useDraftText, useHasDraft } from "@/lib/draft-storage";
import { escapeAction } from "@/lib/stopping";
import { useAutoGrow } from "@/lib/use-auto-grow";
import { useHeldSubmit } from "@/lib/use-held-submit";
import { ArrowUp, Plus, Square } from "lucide-react";
import { memo } from "react";
import { useImperativeHandle } from "react";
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
import { useSlashLauncher } from "./slash-launcher";
import { TagHighlights } from "./tag-highlights";
import { Button } from "./ui/button";
import { Textarea } from "./ui/input";
import { VoiceInput } from "./voice-input";

export type ComposerToolsConfig = {
  attachmentOnly?: boolean;
  attachmentDisabled?: boolean;
  permission?: ComponentProps<typeof PermissionControl>;
  runner: ComponentProps<typeof ProviderProfileSelect> | { control: ReactNode };
  context?: ReturnType<typeof useComposerSession>["context"];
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
  draftKey?: string;
  launcher?: Omit<Parameters<typeof useSlashLauncher>[0], "value" | "onChange">;
  commands?: RefObject<ReturnType<typeof useSlashLauncher> | null>;
  value?: string;
  onChange?: (value: string, caret: number) => void;
  onSend: () => void;
  deferSend?: (form: HTMLFormElement) => void;
  voiceActive: boolean;
  readOnly?: boolean;
  modifiedEnter?: boolean;
  ignoreDrop?: boolean;
  editor: ReturnType<typeof useFollowupComposer>;
  attachment: ReturnType<typeof useComposerAttachments>;
  slash?: Pick<ReturnType<typeof useSlashLauncher>, "menu" | "onKeyDown" | "tags"> & {
    inputProps: Partial<ReturnType<typeof useSlashLauncher>["inputProps"]>;
  };
  header?: ReactNode;
  beforeFiles?: ReactNode;
  afterFiles?: ReactNode;
  tools: ComposerToolsConfig;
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

function ToolRow({ tools, pick }: { tools: ComposerToolsConfig; pick: () => void }) {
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

type FieldProps = Props & { onEscape: (event: KeyboardEvent<HTMLTextAreaElement>) => void };
function DraftField(
  props: FieldProps & { draftKey: string; launcher: NonNullable<Props["launcher"]> },
) {
  const value = useDraftText(props.draftKey);
  const onChange = (text: string) => saveDraft(props.draftKey, text);
  const slash = useSlashLauncher({ ...props.launcher, value, onChange });
  useImperativeHandle(props.commands, () => slash, [slash]);
  return <ComposerField {...props} value={value} onChange={slash.changeInput} slash={slash} />;
}
function ComposerField({
  editor,
  attachment,
  slash,
  value = "",
  inputRef,
  afterFiles,
  beforeFiles,
  label,
  modifiedEnter,
  onChange,
  placeholder,
  readOnly,
  voiceActive,
  onEscape,
}: FieldProps) {
  const draft = editor.value ?? value;
  useAutoGrow(inputRef, draft);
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
    <>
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
          else onChange?.(e.target.value, e.target.selectionStart);
        }}
        onKeyDown={onKeyDown}
      />
    </>
  );
}
function DraftAction({
  draftKey,
  files,
  ...props
}: Omit<ComponentProps<typeof SendAction>, "hasDraft"> & { draftKey?: string; files: boolean }) {
  const present = useHasDraft(draftKey);
  return <SendAction {...props} hasDraft={present || files} />;
}
export const ChatComposer = memo(function ChatComposer(props: Props) {
  const {
    editor,
    attachment,
    actions,
    tools,
    value = "",
    draftKey,
    launcher,
    className,
    deferSend,
    formRef,
    header,
    ignoreDrop,
    onChange,
    onSend,
    readOnly,
    toolbarClass,
    voiceActive,
  } = props;
  const read = () => (draftKey === undefined ? value : (readDraft(draftKey) ?? ""));
  const hasDraft = () => !!read().trim() || attachment.files.length > 0;
  function change(text: string) {
    if (draftKey !== undefined) saveDraft(draftKey, text);
    else onChange?.(text, text.length);
  }
  const blocked = !!readOnly || voiceActive || actions.busy || attachment.loading;
  const holdSubmit = useHeldSubmit(actions.busy, read);
  const canDrop = !editor.editing && !ignoreDrop && !readOnly;
  function submit(form: HTMLFormElement) {
    if (voiceActive || readOnly) return;
    if (editor.editing) return void editor.save();
    if (!hasDraft()) return;
    if (blocked) {
      if (!attachment.loading) holdSubmit(form);
      return;
    }
    if (!actions.running && deferSend) return deferSend(form);
    onSend();
  }
  function stop() {
    if (actions.stopDisabled || actions.stopping) return;
    if (!hasDraft() && actions.lastSent) change(actions.lastSent);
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
      {draftKey !== undefined && launcher ? (
        <DraftField {...props} draftKey={draftKey} launcher={launcher} onEscape={onEscape} />
      ) : (
        <ComposerField {...props} onEscape={onEscape} />
      )}
      {editor.editing ? (
        editor.actions
      ) : (
        <div className={`${toolbarClass} compact-composebar`}>
          <ToolRow tools={tools} pick={attachment.pick} />
          <VoiceInput {...tools.voice} value={read} onChange={change} />
          <DraftAction
            actions={actions}
            blocked={blocked}
            draftKey={draftKey}
            files={!!value.trim() || attachment.files.length > 0}
            onStop={stop}
          />
        </div>
      )}
    </form>
  );
});
