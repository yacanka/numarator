import type { WorkbookMessage } from './index.ts'
import { Workbook } from './workbook.ts'

let book: Workbook
self.onmessage = ({ data }: MessageEvent<WorkbookMessage>) => {
  switch (data.type) {
    case 'start':
      book = new Workbook(data.filters, data.now, undefined, data.statuses)
      break
    case 'append':
      book.append(data.rows)
      break
    case 'finish':
      self.postMessage(book.finish())
      return
  }
  self.postMessage(null)
}
