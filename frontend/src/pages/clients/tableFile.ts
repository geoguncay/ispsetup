import { apiDetail, errorMessage } from '@/lib/apiError'
import api from '@/services/api'

// Parser CSV (RFC 4180): comillas, comillas escapadas (""), saltos de línea dentro de campos,
// BOM y detección automática del delimitador (coma, punto y coma o tabulador).
export function parseCsv(raw: string): string[][] {
  const text = raw.replace(/^\uFEFF/, '')
  const firstLine = text.split(/\r?\n/, 1)[0] ?? ''
  const count = (ch: string) => firstLine.split(ch).length - 1
  const delim = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0]
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++ } else inQuotes = false
      } else field += c
    } else if (c === '"') inQuotes = true
    else if (c === delim) { row.push(field.trim()); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field.trim()); field = ''
      rows.push(row); row = []
    } else field += c
  }
  if (field.length || row.length) { row.push(field.trim()); rows.push(row) }
  return rows.filter(r => r.some(v => v !== ''))
}


export interface TableData {
  headers: string[]
  rows: string[][]
}

/** Lee un .csv/.txt (UTF-8 o Windows-1252) o .xlsx (primera hoja, en el servidor). Lanza Error con un mensaje para el usuario. */
export async function readTableFile(file: File): Promise<TableData> {
  const lower = file.name.toLowerCase()
  try {
    if (lower.endsWith('.xlsx')) {
      const form = new FormData()
      form.append('file', file)
      const { data } = await api.post('/clients/import/parse', form, { headers: { 'Content-Type': 'multipart/form-data' } })
      return { headers: data.headers, rows: data.rows }
    }
    if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
      const buf = await file.arrayBuffer()
      let text: string
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf) }
      catch { text = new TextDecoder('windows-1252').decode(buf) }
      const parsed = parseCsv(text)
      if (!parsed.length) throw new Error('El archivo seleccionado está vacío.')
      return { headers: parsed[0], rows: parsed.slice(1) }
    }
  } catch (err: unknown) {
    throw new Error(apiDetail(err) ?? errorMessage(err) ?? 'No se pudo leer el archivo. Verifica que no esté dañado.')
  }
  throw new Error('Formato no admitido. Sube un archivo .csv o .xlsx.')
}
