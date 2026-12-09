import * as vscode from "vscode";
import { promises as fs } from "fs";
import { basename, dirname, join } from "path";
import { render } from 'ejs';
import tinycolor from 'tinycolor2';

enum BultinTemplateVar {
  remResult = "_REM_RESULT_",
  varName = "_VAR_NAME_",
  matchedText = "_MATCHED_TEXT_",
}
let variableMapper = new Map<string, Set<string>>();
let variablesReady: Promise<void> = Promise.resolve();

async function waitForVariables() {
  let pending: Promise<void>;
  do {
    pending = variablesReady;
    await pending;
  } while (pending !== variablesReady);
}
let rootFontSize: number;
let pxReplaceOptions: string[];
let colorReplaceOptions: string[];

function normalizeSizeValue(str: string) {
  const sizeReg = /\b\d+(px|rem|em)\b/g;
  const result = str.toLowerCase().match(sizeReg);
  if (result) {
    return result.join(" ");
  } else {
    return null;
  }
}

function normalizeColorValue(str: string) {
  if (str) {
    const color = tinycolor(str);
    return color.isValid() ? tinycolor(str).toHex8String() : null;
  } else {
    return null;
  }
}

async function getVariablesMapper(path: string) {
  const text = await fs.readFile(path, { encoding: "utf8" });
  const matches = text.matchAll(/(?<!\/\/\s*)((?:\$|@|--)[\w-]+)\s*:[ \t]*([^;\n]+)/gi);
  const varMapper = new Map<string, Set<string>>();
  if (matches) {
    for (const match of matches) {
      let [varName, varValue] = [match[1], match[2]];
      varValue = normalizeSizeValue(varValue) || normalizeColorValue(varValue) || varValue || "";

      if (varName.startsWith('--')) {
        varName = `var(${varName})`;
      }
      if (!varMapper.get(varValue)) {
        varMapper.set(varValue, new Set());
      }
      varMapper.get(varValue)!.add(varName);
    }
  }
  return varMapper;
}

const renderVarNamesTpl = (tplString: string, varNames: Array<string>, context: any) => {
  return varNames.map((varName) => {
    return render(tplString, { [BultinTemplateVar.varName]: varName, ...context });
  });
};

const renderOptions = (optionTpls: string[], varNames: Set<string>, context: any) => {
  let result: string[] = [];
  for (const option of optionTpls) {
    if (option.includes(BultinTemplateVar.varName)) {
      result = result.concat(renderVarNamesTpl(option, Array.from(varNames), context));
    } else {
      result.push(render(option, context));
    }
  }
  return result;
};

export async function showQuickPick() {
  await waitForVariables();
  const quickPick = vscode.window.createQuickPick();
  quickPick.matchOnDescription = true;
  quickPick.ignoreFocusOut = true;
  quickPick.placeholder = 'Search var name and value';
  const options: vscode.QuickPickItem[] = [];
  variableMapper.forEach((values, key) => {
    options.push(
      ...Array.from(values).map(i => ({ label: i, description: key }))
    );
  });

  quickPick.items = options;
  quickPick.onDidHide(() => quickPick.dispose());
  quickPick.show();

  quickPick.onDidChangeSelection((i) => {
    quickPick.hide();
    const selected = i[0];
    const editor = vscode.window.activeTextEditor;
    if (!editor || !selected) {
      return;
    }
    const text = selected.label;
    editor.edit(textEditorEdit => editor.selections.forEach(selection => textEditorEdit.replace(selection, text)));
  });
}

export function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel("CSS Action");
  let watchers: vscode.FileSystemWatcher[] = [];
  let paths: string[] = [];
  let revision = 0;

  const refreshVariables = () => {
    const currentRevision = ++revision;
    // Never offer variables from a previous configuration while loading.
    variableMapper = new Map();
    variablesReady = Promise.all(paths.map(async (path) => {
      try {
        return await getVariablesMapper(path);
      } catch (error) {
        output.appendLine(`Unable to read variables from ${path}: ${String(error)}`);
        return new Map<string, Set<string>>();
      }
    })).then((mappers) => {
      // A configuration change or another file event may finish before this read.
      if (currentRevision !== revision) {
        return;
      }
      const merged = new Map<string, Set<string>>();
      for (const mapper of mappers) {
        mapper.forEach((names, value) => {
          const combined = merged.get(value) || new Set<string>();
          names.forEach((name) => combined.add(name));
          merged.set(value, combined);
        });
      }
      variableMapper = merged;
    });
  };

  const updateOptions = () => {
    const config = vscode.workspace.getConfiguration("cssAction");
    rootFontSize = config.get<number>("rootFontSize")!;
    pxReplaceOptions = config.get<string[]>("pxReplaceOptions")!;
    colorReplaceOptions = config.get<string[]>("colorReplaceOptions")!;
  };

  const updateFiles = () => {
    watchers.forEach((watcher) => watcher.dispose());
    watchers = [];
    const config = vscode.workspace.getConfiguration("cssAction");
    const configured = config.get<string | string[]>("variablesFile");
    const files = typeof configured === "string"
      ? [configured]
      : Array.isArray(configured)
        ? configured
        : [];
    // Preserve the existing first-workspace-folder path convention.
    const folders = vscode.workspace.workspaceFolders;
    const folder = folders && folders[0];
    paths = folder ? Array.from(new Set(files
      .filter((file) => typeof file === "string" && file.trim().length > 0)
      .map((file) => join(folder.uri.fsPath, file)))) : [];
    for (const path of paths) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(dirname(path), basename(path))
      );
      watcher.onDidCreate(refreshVariables);
      watcher.onDidChange(refreshVariables);
      watcher.onDidDelete(refreshVariables);
      watchers.push(watcher);
    }
    refreshVariables();
  };

  context.subscriptions.push(
    output,
    new vscode.Disposable(() => {
      ++revision;
      watchers.forEach((watcher) => watcher.dispose());
      variableMapper.clear();
    }),
    vscode.languages.registerCodeActionsProvider(
      ColorVarReplacer.documentSelectors,
      new ColorVarReplacer(),
      { providedCodeActionKinds: ColorVarReplacer.providedCodeActionKinds }
    ),
    vscode.languages.registerCodeActionsProvider(
      PxReplacer.documentSelectors,
      new PxReplacer(),
      { providedCodeActionKinds: PxReplacer.providedCodeActionKinds }
    ),
    vscode.commands.registerCommand('cssAction.pickVariable', showQuickPick),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("cssAction")) {
        return;
      }
      updateOptions();
      if (event.affectsConfiguration("cssAction.variablesFile")) {
        updateFiles();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(updateFiles)
  );
  updateOptions();
  updateFiles();
  return variablesReady;
}

abstract class RegexReplacer implements vscode.CodeActionProvider {
  public abstract regex: RegExp;

  public static documentSelectors = [
    { language: "css" },
    { language: "scss" },
    { language: "less" },
    { language: "vue" },
    { language: "javascriptreact" },
    { language: "typescriptreact" },
  ];

  public static readonly providedCodeActionKinds = [
    vscode.CodeActionKind.QuickFix,
  ];

  public async provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range
  ): Promise<vscode.CodeAction[] | undefined> {
    const [matchResult, line] = this.isMatchRegex(document, range);
    if (!matchResult) {
      return;
    }
    const lineRange = line.range;
    const originText = matchResult[0].trim();

    const originRange = new vscode.Range(
      lineRange.start.translate(0, matchResult.index),
      lineRange.start.translate(0, matchResult.index + originText.length)
    );

    await waitForVariables();
    const targetTexts = this.getReplaceTargets(originText);

    const fixes = targetTexts.map((targetText) =>
      this.createFix(document, originRange, targetText, originText)
    );

    if (fixes.length) {
      fixes[0].isPreferred = true;
    }

    return fixes;
  }

  public abstract getReplaceTargets(originText: string): string[];

  private isMatchRegex(
    document: vscode.TextDocument,
    range: vscode.Range
  ): [RegExpExecArray | null, vscode.TextLine] {
    const line = document.lineAt(range.start);
    const matchResult = this.regex.exec(line.text);
    return [matchResult, line];
  }

  private createFix(
    document: vscode.TextDocument,
    range: vscode.Range,
    targetText: string,
    originText: string
  ): vscode.CodeAction {
    const fix = new vscode.CodeAction(
      `Replace [ ${originText} ] with ${targetText}`,
      vscode.CodeActionKind.QuickFix
    );
    fix.edit = new vscode.WorkspaceEdit();
    fix.edit.replace(document.uri, range, targetText);
    return fix;
  }
}

/**
 * Provides code actions for converting px.
 */
class PxReplacer extends RegexReplacer {
  public regex = new RegExp("(-?\\d+(px|rem|em)\\s*)+(?![^(]*\\))", 'i');

  private calcRem(originText: string): string {
    return originText
      .split(/\s+/)
      .map((item) => {
        const unit = item.replace(/\d+/, "");
        if (unit === "px") {
          const result = parseInt(item) / rootFontSize;
          const resultStr = result.toFixed(4).replace(/\.?0+$/, "");
          return `${resultStr}rem`;
        } else {
          return item;
        }
      })
      .join(" ");
  }

  public getReplaceTargets(originText: string): string[] {
    const normalizedOrigin = normalizeSizeValue(originText) || "";

    const varNames = variableMapper.get(normalizedOrigin) || new Set();
    const context = {
      [BultinTemplateVar.matchedText]: originText,
      [BultinTemplateVar.remResult]: this.calcRem(normalizedOrigin)
    };
    return renderOptions(pxReplaceOptions, varNames, context);
  }
}

/**
 * Provides code actions for converting hex color string to a color var.
 */


const colorRegexParts = [
  '(#[0-9a-f]{3,8}\\b)',
  '(rgb|hsl)a?[^)]*\\)',
  `(\\b(${Object.keys(tinycolor.names).join('|')})\\b)`
];

const colorRegex = new RegExp(colorRegexParts.join("|"), 'i');


class ColorVarReplacer extends RegexReplacer {
  public regex = colorRegex;

  public getReplaceTargets(originText: string): string[] {
    const colorStr = tinycolor(originText).toHex8String();
    const varNames = variableMapper.get(colorStr) || new Set();
    const context = {
      [BultinTemplateVar.matchedText]: originText
    };

    return renderOptions(colorReplaceOptions, varNames, context);
  }
}
