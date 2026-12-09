import { expect } from 'vitest'
import * as vscode from 'vscode'
import { documentEdits, UnsupportedLineEndingsError } from '../src/formatting'

/**
 * Run against both real Extension Hosts, where VS Code owns ranges and EOL edits.
 */
export async function verifyFormattingBoundaries(
  document: vscode.TextDocument,
): Promise<void> {
  const source = document.getText()

  for (const range of [
    new vscode.Range(0, 0, 0, 0),
    new vscode.Range(0, 0, 0, 3),
    new vscode.Range(0, 0, document.lineCount, 0),
  ]) {
    const edits = await vscode.commands.executeCommand<
      vscode.TextEdit[] | undefined
    >('vscode.executeFormatRangeProvider', document.uri, range, {
      tabSize: 2,
      insertSpaces: true,
    })

    expect(edits ?? [], 'range formatting must return no edits').toHaveLength(0)
  }
  for (const output of ['var x = 1\r\nvar y = 2\n', 'var x = 1\r']) {
    expect(() => documentEdits(document, source, output, 'preserve')).toThrow(
      UnsupportedLineEndingsError,
    )
  }

  expect(documentEdits(document, source, source, 'crlf')).toHaveLength(0)
  expect(document.getText()).toBe(source)
}
