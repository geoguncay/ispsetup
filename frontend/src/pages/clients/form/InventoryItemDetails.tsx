import type { InventoryItemOption, SelectedInventoryItem } from './schema'

interface InventoryItemDetailsProps {
  item: SelectedInventoryItem
  /** Artículo del inventario elegido; si no está en la lista cargada se usan los datos guardados en la fila. */
  article: InventoryItemOption | undefined
}

/** Datos del artículo elegido, solo lectura. Sin artículo muestra los nombres de los campos como placeholder. */
export function InventoryItemDetails({ item, article }: InventoryItemDetailsProps) {
  const hasArticle = Boolean(item.inventory_item_id)
  const fields = [
    { label: 'Nombre del producto', value: article?.name ?? item.item_name },
    { label: 'Modelo', value: article?.model ?? '' },
    { label: 'Código / SKU', value: article?.code ?? item.item_code },
    { label: 'Categoría del producto', value: article?.category ?? '' },
  ]

  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      {fields.map((field) => (
        <div key={field.label}>
          <label className="text-[10px] text-muted-foreground font-semibold uppercase">{field.label}</label>
          <input
            type="text"
            readOnly
            tabIndex={-1}
            value={hasArticle ? field.value : ''}
            placeholder={field.label}
            className="input-field text-xs font-sans bg-secondary/30 cursor-default select-text"
            aria-readonly="true"
          />
        </div>
      ))}
    </div>
  )
}
