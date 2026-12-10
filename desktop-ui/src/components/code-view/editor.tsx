import type { DiffMode } from "@/lib/code-view";
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { useEffect, useRef } from "react";
export default function CodeEditor({
  path,
  after,
  before,
  mode,
  line,
}: { path: string; after: string; before?: string; mode: DiffMode; line?: number }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    let live = true;
    const language = new Compartment();
    const shared = (): Extension[] => [
      basicSetup,
      EditorState.readOnly.of(true),
      EditorView.lineWrapping,
      language.of([]),
    ];
    const diff = before !== undefined;
    const collapse = { margin: 3, minSize: 6 };
    let views: EditorView[];
    let destroy: () => void;
    if (diff && mode === "split") {
      const merge = new MergeView({
        parent,
        a: { doc: before, extensions: shared() },
        b: { doc: after, extensions: shared() },
        collapseUnchanged: collapse,
        gutter: true,
      });
      views = [merge.a, merge.b];
      destroy = () => merge.destroy();
    } else {
      const view = new EditorView({
        parent,
        state: EditorState.create({
          doc: after,
          extensions: [
            ...shared(),
            ...(diff
              ? [
                  unifiedMergeView({
                    original: before,
                    mergeControls: false,
                    collapseUnchanged: collapse,
                  }),
                ]
              : []),
          ],
        }),
      });
      views = [view];
      destroy = () => view.destroy();
    }
    const described = LanguageDescription.matchFilename(languages, path.split("/").pop() || path);
    void described
      ?.load()
      .then((support) => {
        if (!live) return;
        for (const v of views) v.dispatch({ effects: language.reconfigure(support) });
      })
      .catch(() => {});
    const main = views.at(-1);
    if (main && line && line > 0 && line <= main.state.doc.lines) {
      const at = main.state.doc.line(line).from;
      main.dispatch({
        selection: { anchor: at },
        effects: EditorView.scrollIntoView(at, { y: "center" }),
      });
    }
    return () => {
      live = false;
      destroy();
    };
  }, [path, after, before, mode, line]);
  return <div ref={host} className="code-editor" />;
}
