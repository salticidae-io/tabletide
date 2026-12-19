"use client";

import { useEffect, useRef } from "react";
import { completionKeymap } from "@codemirror/autocomplete";
import { history, historyKeymap, standardKeymap } from "@codemirror/commands";
import { sql, MySQL, StandardSQL } from "@codemirror/lang-sql";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState } from "@codemirror/state";
import { tags } from "@lezer/highlight";
import { EditorView, keymap } from "@codemirror/view";
import { useI18n } from "./I18nProvider";

type SqlEditorProps = {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onRun: () => void;
  readonly engine: "mysql" | "clickhouse";
  readonly tables: readonly string[];
  readonly columns: readonly { readonly name: string }[];
  readonly selectedTable: string;
};

const sqlHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--editor-keyword)", fontWeight: "600" },
  { tag: tags.name, color: "var(--editor-name)" },
  { tag: tags.typeName, color: "var(--editor-type)" },
  { tag: tags.literal, color: "var(--editor-literal)" },
  { tag: tags.string, color: "var(--editor-string)" },
  { tag: tags.comment, color: "var(--editor-comment)", fontStyle: "italic" },
  { tag: tags.operator, color: "var(--editor-operator)" },
  { tag: tags.punctuation, color: "var(--editor-operator)" },
]);

function sqlLanguage(
  engine: SqlEditorProps["engine"],
  tables: readonly string[],
  columns: SqlEditorProps["columns"],
  selectedTable: string,
) {
  return sql({
    dialect: engine === "mysql" ? MySQL : StandardSQL,
    schema: Object.fromEntries(tables.map((table) => [
      table,
      table === selectedTable ? columns.map(({ name }) => name) : [],
    ])),
    upperCaseKeywords: true,
  });
}

export default function SqlEditor({ value, onChange, onRun, engine, tables, columns, selectedTable }: SqlEditorProps) {
  const { dict } = useI18n();
  const mountRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageCompartment = useRef(new Compartment());
  const callbacksRef = useRef({ onChange, onRun });

  useEffect(() => {
    callbacksRef.current = { onChange, onRun };
  }, [onChange, onRun]);

  useEffect(() => {
    const parent = mountRef.current;
    if (parent === null) return;

    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: "",
        extensions: [
          languageCompartment.current.of(sqlLanguage(engine, [], [], "")),
          history(),
          syntaxHighlighting(sqlHighlightStyle),
          keymap.of([
            {
              key: "Mod-Enter",
              run: () => {
                callbacksRef.current.onRun();
                return true;
              },
            },
            ...completionKeymap,
            ...historyKeymap,
            ...standardKeymap,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) callbacksRef.current.onChange(update.state.doc.toString());
          }),
          EditorView.contentAttributes.of({
            role: "textbox",
            "aria-label": dict.editor.statementLabel,
            "aria-describedby": "sql-editor-hint",
            "aria-multiline": "true",
            spellcheck: "false",
          }),
          EditorView.theme({
            "&": {
              backgroundColor: "var(--editor-background)",
              color: "var(--editor-foreground)",
              fontSize: "1rem",
            },
            ".cm-content": {
              minHeight: "11rem",
              padding: "1rem",
              fontFamily: "var(--font-mono)",
              caretColor: "var(--editor-cursor)",
            },
            ".cm-scroller": { overflow: "auto", fontFamily: "var(--font-mono)" },
            "&.cm-focused": { outline: "2px solid var(--editor-focus)", outlineOffset: "-2px" },
            ".cm-selectionBackground": { backgroundColor: "var(--editor-selection)" },
          }),
        ],
      }),
    });

    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [engine, dict.editor.statementLabel]);

  useEffect(() => {
    const view = viewRef.current;
    if (view === null || view.state.doc.toString() === value) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      selection: { anchor: value.length },
    });
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (view === null) return;
    view.dispatch({
      effects: languageCompartment.current.reconfigure(sqlLanguage(engine, tables, columns, selectedTable)),
    });
  }, [engine, tables, columns, selectedTable]);

  return <div ref={mountRef} className="min-h-44 w-full bg-slate-950/40 text-base leading-6" />;
}