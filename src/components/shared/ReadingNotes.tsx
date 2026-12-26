// Says how plus and minus were read when a file has no words for it, and lets the bookkeeper switch it.

import { readingNotes, type CsvList } from '@/lib/parse-csv-statement'

interface ReadingNotesProps {
  filename?: string
  lists: CsvList[] | undefined
  /** Left out where the numbers are only used, not set. */
  onSwitch?: (index: number) => void
}

export function ReadingNotes({ filename, lists = [], onSwitch }: ReadingNotesProps) {
  if (lists.length === 0) return null
  return (
    <ul className="space-y-1 rounded-md border border-warning/40 bg-warning/5 px-3 py-2 text-xs text-gray-700">
      {readingNotes({ lists }).map((note, i) => (
        <li key={i} className="flex flex-wrap items-center gap-2">
          <span>{filename && `${filename}: `}{note} Please check.</span>
          {onSwitch && (
            <button type="button" onClick={() => onSwitch(i)} className="font-medium text-primary underline">
              Switch money in and out
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}
