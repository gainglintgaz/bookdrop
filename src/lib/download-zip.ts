// src/lib/download-zip.ts
// Client-side ZIP generation using JSZip.
// Downloads all uploaded files for a client + period as a single ZIP.

import JSZip from 'jszip'
import { supabase } from '@/lib/supabase'
import { isDemoMode } from '@/lib/mode'
import type { DocumentUpload } from '@/types'

/**
 * Returns the names of files that could not be downloaded (empty when all are there).
 * They are named on screen and in a note inside the ZIP, so a partial ZIP is never
 * mistaken for a complete one.
 */
export async function downloadUploadsAsZip(
  uploads: DocumentUpload[],
  zipFilename: string,
): Promise<string[]> {
  if (uploads.length === 0) return []

  if (isDemoMode) {
    alert(`Demo Mode: ZIP download simulated for ${uploads.length} file(s) as "${zipFilename}"`)
    return []
  }

  const zip = new JSZip()

  // Download all files first
  const downloadResults = await Promise.all(
    uploads.map(async (upload) => {
      const { data, error } = await supabase.storage
        .from('documents')
        .download(upload.storage_path)

      if (error || !data) {
        console.error(`Failed to download ${upload.filename_original}:`, error)
        return null
      }

      return { originalName: upload.filename_original, data }
    })
  )

  const missing = uploads.filter((_, i) => !downloadResults[i]).map(u => u.filename_original)
  if (missing.length === uploads.length) {
    alert(`No ZIP was made. None of the files could be downloaded:\n\n${missing.join('\n')}`)
    return missing
  }

  // Add to ZIP with deduplication
  const usedNames = new Set<string>()
  for (const result of downloadResults) {
    if (!result) continue
    const original = result.originalName
    const ext = original.includes('.') ? '.' + original.split('.').pop() : ''
    const base = original.includes('.') ? original.slice(0, original.lastIndexOf('.')) : original
    let filename = original
    let counter = 1
    while (usedNames.has(filename)) {
      counter++
      filename = `${base} (${counter})${ext}`
    }
    usedNames.add(filename)
    zip.file(filename, result.data)
  }

  if (missing.length > 0) {
    zip.file(
      'MISSING FILES.txt',
      `This ZIP is not complete. These files could not be downloaded:\r\n\r\n${missing.join('\r\n')}\r\n`,
    )
  }

  // Generate ZIP and trigger browser download
  const blob = await zip.generateAsync({ type: 'blob' })
  const url = URL.createObjectURL(blob)

  const a = document.createElement('a')
  a.href = url
  a.download = zipFilename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)

  if (missing.length > 0) {
    alert(`The ZIP is not complete. These files could not be downloaded:\n\n${missing.join('\n')}`)
  }
  return missing
}
