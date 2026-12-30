import JSZip from 'jszip'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DocumentUpload } from '../src/types'

const { download } = vi.hoisted(() => ({ download: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: { storage: { from: () => ({ download }) } } }))
vi.mock('@/lib/mode', () => ({ isDemoMode: false }))

import { downloadUploadsAsZip } from '../src/lib/download-zip'

const upload = (name: string) => ({ filename_original: name, storage_path: name }) as DocumentUpload
const alert = vi.fn()
const click = vi.fn()
let saved: Blob | null

beforeEach(() => {
  saved = null
  alert.mockReset()
  click.mockReset()
  vi.stubGlobal('alert', alert)
  vi.stubGlobal('document', {
    createElement: () => ({ click }),
    body: { appendChild: vi.fn(), removeChild: vi.fn() },
  })
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { saved = blob as Blob; return 'blob:x' })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  download.mockImplementation(async (path: string) =>
    path.startsWith('gone') ? { data: null, error: { message: 'not found' } } : { data: new Uint8Array([1]), error: null })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const namesInZip = async () => Object.keys((await JSZip.loadAsync(await saved!.arrayBuffer())).files)

it('names the files that are missing, on screen and inside the ZIP', async () => {
  const missing = await downloadUploadsAsZip([upload('bank.pdf'), upload('gone.pdf')], 'acme.zip')
  expect(missing).toEqual(['gone.pdf'])
  expect(alert.mock.calls[0][0]).toContain('gone.pdf')
  expect(await namesInZip()).toEqual(['bank.pdf', 'MISSING FILES.txt'])
  const zip = await JSZip.loadAsync(await saved!.arrayBuffer())
  expect(await zip.file('MISSING FILES.txt')!.async('string')).toContain('gone.pdf')
})

it('does not hand over an empty ZIP when every file failed', async () => {
  expect(await downloadUploadsAsZip([upload('gone.pdf')], 'acme.zip')).toEqual(['gone.pdf'])
  expect(alert).toHaveBeenCalledOnce()
  expect(click).not.toHaveBeenCalled()
})

it('says nothing when every file is there, and keeps equal names apart', async () => {
  expect(await downloadUploadsAsZip([upload('scan.jpg'), upload('scan.jpg')], 'acme.zip')).toEqual([])
  expect(alert).not.toHaveBeenCalled()
  expect(await namesInZip()).toEqual(['scan.jpg', 'scan (2).jpg'])
})

it.each(['MISSING FILES.txt', 'missing files.TXT'])('keeps a client file called "%s" next to the note', async name => {
  await downloadUploadsAsZip([upload(name), upload('Missing Files (2).txt'), upload('gone.pdf')], 'acme.zip')
  expect(await namesInZip()).toEqual([name, 'Missing Files (2).txt', 'MISSING FILES (3).txt'])
  const zip = await JSZip.loadAsync(await saved!.arrayBuffer())
  expect(await zip.file(name)!.async('uint8array')).toEqual(new Uint8Array([1]))
  expect(await zip.file('MISSING FILES (3).txt')!.async('string')).toContain('gone.pdf')
})

it('keeps client files apart whose names differ only in upper and lower case', async () => {
  await downloadUploadsAsZip([upload('Scan.jpg'), upload('scan.JPG')], 'acme.zip')
  expect(await namesInZip()).toEqual(['Scan.jpg', 'scan (2).JPG'])
})
