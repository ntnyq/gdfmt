import { assert, expect } from 'vitest'
import * as vscode from 'vscode'
import { documentEdits, UnsupportedLineEndingsError } from '../src/formatting'
import { verifyFormattingBoundaries } from './formatting-boundaries'
import { preservationCases } from './preservation-cases'

async function expectDocumentText(
  document: vscode.TextDocument,
  expected: string,
  action: () => Thenable<unknown>,
): Promise<void> {
  // Command/save acknowledgements can precede document-change notifications.
  // Require both the completed action and exact text, without a fixed delay.
  let timeout: ReturnType<typeof setTimeout> | undefined
  let subscription: vscode.Disposable | undefined

  try {
    await new Promise<void>((done, reject) => {
      let isActionComplete = false
      const check = (): void => {
        if (isActionComplete && document.getText() === expected) done()
      }

      subscription = vscode.workspace.onDidChangeTextDocument(event => {
        if (event.document === document) check()
      })
      timeout = setTimeout(
        () =>
          reject(
            new Error(
              `document did not reach expected text: ${JSON.stringify(document.getText())}`,
            ),
          ),
        5_000,
      )
      void Promise.resolve()
        .then(action)
        .then(() => {
          isActionComplete = true
          check()
        }, reject)
    })
    expect(document.getText()).toBe(expected)
  } finally {
    clearTimeout(timeout)
    subscription?.dispose()
  }
}

async function waitForSaveParticipants(): Promise<void> {
  // VS Code registers its built-in trim and format participants together. Probe
  // that host capability before testing gdfmt, independently of any formatter.
  const folder = vscode.workspace.workspaceFolders?.[0]

  assert.isOk(folder)
  const document = await vscode.workspace.openTextDocument(
    vscode.Uri.joinPath(folder.uri, 'ready.txt'),
  )
  const editor = await vscode.window.showTextDocument(document)
  const deadline = Date.now() + 5_000

  for (let attempt = 0; Date.now() < deadline; attempt++) {
    const expected = `ready ${attempt}\n`

    await editor.edit(builder =>
      builder.replace(
        new vscode.Range(0, 0, document.lineCount, 0),
        `ready ${attempt} \n`,
      ),
    )
    expect(await document.save()).toBe(true)

    if (document.getText() === expected) {
      expect(
        new TextDecoder().decode(
          await vscode.workspace.fs.readFile(document.uri),
        ),
      ).toBe(expected)

      return
    }
  }

  assert.fail('VS Code built-in save participants did not become ready')
}

export async function run(): Promise<void> {
  await waitForSaveParticipants()
  const extension = vscode.extensions.getExtension('ntnyq.gdfmt')

  assert.isOk(extension)
  await extension.activate()

  if (process.env.GDFMT_TEST_GODOT_TOOLS === '1') {
    const godotTools = vscode.extensions.getExtension('geequlim.godot-tools')

    assert.isOk(
      godotTools,
      'Godot Tools must be installed in the isolated test profile',
    )
    await godotTools.activate()
    expect(godotTools.isActive).toBe(true)
  }

  assert.isOk(vscode.workspace.workspaceFolders?.length === 3)

  for (const folder of vscode.workspace.workspaceFolders) {
    const indentWidth =
      folder.name === 'nested' ? 6 : folder.name === 'first' ? 2 : 4
    const document = await vscode.workspace.openTextDocument(
      vscode.Uri.joinPath(folder.uri, 'example.gd'),
    )

    await vscode.window.showTextDocument(document)
    const edit = new vscode.WorkspaceEdit()

    edit.replace(
      document.uri,
      new vscode.Range(0, 0, document.lineCount, 0),
      'func example():\n\tvar value=2\n',
    )
    expect(await vscode.workspace.applyEdit(edit)).toBe(true)
    const unformatted = document.getText()

    // Editor actions honor the selected default when multiple providers exist.
    await vscode.commands.executeCommand('editor.action.formatDocument')
    expect(document.getText(), 'provider must format unsaved text').not.toBe(
      unformatted,
    )
    expect(document.getText()).toBe(
      `func example():\n${' '.repeat(indentWidth)}var value = 2\n`,
    )
    // Saving must invoke the selected formatter and use the current editor text.
    const change = new vscode.WorkspaceEdit()

    change.replace(
      document.uri,
      new vscode.Range(1, 0, 1, document.lineAt(1).text.length),
      '\tvar value=3',
    )
    await vscode.workspace.applyEdit(change)
    const saved = `func example():\n${' '.repeat(indentWidth)}var value = 3\n`

    await expectDocumentText(document, saved, () => document.save())
    expect(
      new TextDecoder().decode(
        await vscode.workspace.fs.readFile(document.uri),
      ),
    ).toBe(saved)
    // Format Document is an editor action with a single undo step.
    await vscode.window.activeTextEditor?.edit(builder =>
      builder.replace(
        new vscode.Range(1, 0, 1, document.lineAt(1).text.length),
        '\tvar value=4',
      ),
    )
    const beforeFormatting = document.getText()

    await vscode.commands.executeCommand('editor.action.formatDocument')
    expect(document.getText()).toContain('value = 4')
    await expectDocumentText(document, beforeFormatting, () =>
      vscode.commands.executeCommand('undo'),
    )
  }

  const first = vscode.workspace.workspaceFolders.find(
    folder => folder.name === 'first',
  )

  assert.isOk(first)

  for (const [lineEnding, before, after, expectedEol] of [
    ['crlf', 'var x = 1\n', 'var x = 1\r\n', vscode.EndOfLine.CRLF],
    ['lf', 'var x = 1\r\n', 'var x = 1\n', vscode.EndOfLine.LF],
    ['crlf', 'var 名称="😀"\n', 'var 名称 = "😀"\r\n', vscode.EndOfLine.CRLF],
    ['preserve', 'var x=1\r\n', 'var x = 1\r\n', vscode.EndOfLine.CRLF],
  ] as const) {
    const document: vscode.TextDocument =
      await vscode.workspace.openTextDocument(
        vscode.Uri.joinPath(first.uri, 'eol', lineEnding, 'example.gd'),
      )
    const editor = await vscode.window.showTextDocument(document)

    await editor.edit(builder => {
      builder.setEndOfLine(
        before.includes('\r\n') ? vscode.EndOfLine.CRLF : vscode.EndOfLine.LF,
      )
      builder.replace(new vscode.Range(0, 0, document.lineCount, 0), before)
    })
    await vscode.commands.executeCommand('editor.action.formatDocument')
    expect(document.getText()).toBe(after)
    expect(document.eol).toBe(expectedEol)
    await vscode.commands.executeCommand('editor.action.formatDocument')
    expect(document.getText(), 'EOL conversion must be idempotent').toBe(after)
    await expectDocumentText(document, before, () =>
      vscode.commands.executeCommand('undo'),
    )
    expect(
      document.getText(),
      'formatting and EOL conversion share one undo step',
    ).toBe(before)
    await expectDocumentText(document, after, () => document.save())
  }
  for (const test of preservationCases) {
    const document: vscode.TextDocument =
      await vscode.workspace.openTextDocument(
        vscode.Uri.joinPath(first.uri, 'preservation', test.name, 'example.gd'),
      )
    const editor = await vscode.window.showTextDocument(document)

    await editor.edit(builder => {
      builder.setEndOfLine(
        test.source.includes('\r\n')
          ? vscode.EndOfLine.CRLF
          : vscode.EndOfLine.LF,
      )
      builder.replace(
        new vscode.Range(0, 0, document.lineCount, 0),
        test.source,
      )
    })
    const eol = document.eol

    if (test.rejects)
      expect(
        () =>
          documentEdits(document, test.source, test.formatted, test.lineEnding),
        test.name,
      ).toThrow(UnsupportedLineEndingsError)

    const expected = test.rejects ? test.source : test.formatted

    await vscode.commands.executeCommand('editor.action.formatDocument')
    expect(document.getText(), test.name).toBe(expected)
    expect(document.eol, `${test.name}: retained bytes determine EOL`).toBe(eol)
    await vscode.commands.executeCommand('editor.action.formatDocument')
    expect(document.getText(), `${test.name}: idempotence`).toBe(expected)
    await expectDocumentText(document, expected, () => document.save())
    expect(document.getText(), `${test.name}: save formatting`).toBe(expected)
    expect(
      new TextDecoder().decode(
        await vscode.workspace.fs.readFile(document.uri),
      ),
    ).toBe(expected)
  }

  const untitled = await vscode.workspace.openTextDocument({
    language: 'gdscript',
    content: 'var unsaved=1\n',
  })

  await vscode.window.showTextDocument(untitled)
  await verifyFormattingBoundaries(untitled)
  await vscode.commands.executeCommand('editor.action.formatDocument')
  expect(untitled.getText()).toBe('var unsaved = 1\n')
  await vscode.commands.executeCommand('gdfmt.restartServer')
  await vscode.window.activeTextEditor?.edit(builder =>
    builder.replace(
      new vscode.Range(0, 0, untitled.lineCount, 0),
      'var after_restart=1\n',
    ),
  )
  await vscode.commands.executeCommand('editor.action.formatDocument')
  expect(untitled.getText()).toBe('var after_restart = 1\n')
}
