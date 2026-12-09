import { assert, expect } from 'vitest'
import * as vscode from 'vscode'

declare const EXPECTED_EXTENSION_VERSION: string
declare const EXPECTED_CORE_VERSION: string
declare const EXPECTED_UI_KIND: number

/**
 * Runs with a separate test driver; gdfmt itself must come from the Gallery.
 */
async function runSuite(): Promise<void> {
  const extension = vscode.extensions.getExtension('ntnyq.gdfmt')
  assert.isOk(extension, 'Gallery extension is missing')
  expect(extension.extensionUri.path).not.toMatch(/^\/static\/devextensions\//)
  expect(extension.packageJSON.version).toBe(EXPECTED_EXTENSION_VERSION)
  expect(extension.packageJSON.gdfmtVersion).toBe(EXPECTED_CORE_VERSION)
  expect(vscode.env.uiKind).toBe(EXPECTED_UI_KIND)

  if (EXPECTED_UI_KIND === vscode.UIKind.Web)
    expect(globalThis.crossOriginIsolated).toBe(false)

  await extension.activate()
  const document = await vscode.workspace.openTextDocument({
    language: 'gdscript',
    content: 'var value=1\n',
  })
  const editor = await vscode.window.showTextDocument(document)
  const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>(
    'vscode.executeFormatDocumentProvider',
    document.uri,
    { tabSize: 4, insertSpaces: false },
  )
  assert.isOk(edits?.length, 'Gallery formatter returned no edits')
  await editor.edit(builder => {
    for (const edit of edits) builder.replace(edit.range, edit.newText)
  })

  expect(document.getText()).toBe('var value = 1\n')

  await vscode.commands.executeCommand('gdfmt.restartServer')
  await editor.edit(builder =>
    builder.replace(
      new vscode.Range(0, 0, document.lineCount, 0),
      'var restarted=2\n',
    ),
  )
  const restartedEdits = await vscode.commands.executeCommand<
    vscode.TextEdit[]
  >('vscode.executeFormatDocumentProvider', document.uri, {
    tabSize: 4,
    insertSpaces: false,
  })

  assert.isOk(
    restartedEdits?.length,
    'Restarted Gallery formatter returned no edits',
  )

  await editor.edit(builder => {
    for (const edit of restartedEdits) builder.replace(edit.range, edit.newText)
  })

  expect(document.getText()).toBe('var restarted = 2\n')

  console.log(
    `Gallery ${EXPECTED_EXTENSION_VERSION} / core ${EXPECTED_CORE_VERSION}: activation, formatting and restart passed`,
  )
}

export async function run(): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined

  try {
    await Promise.race([
      runSuite(),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error('Gallery consumer timed out')),
          60_000,
        )
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}
