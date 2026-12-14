import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import type { MenuItem } from '@/lib/types';
import { Badge, Button, Card, CardHeader, Dialog, Empty, ErrorAlert, Field, Input, Loading, PageHeader, Switch } from '@/components/ui';
import { IconPlus } from '@/components/icons';

const SUGGESTED = ['Starters', 'Mains', 'Rice & breads', 'Drinks', 'Desserts'];

/** The food menu waiters bill from. Editing a price never changes bills already issued. */
export function MenuPage() {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<MenuItem | 'new' | null>(null);
  const q = useQuery({ queryKey: ['menu'], queryFn: () => api<{ items: MenuItem[] }>('/menu') });
  const toggle = useMutation({
    mutationFn: (m: MenuItem) => api(`/admin/menu/${m.id}`, { method: 'PATCH', body: { isActive: !m.isActive } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['menu'] }),
  });
  const items = q.data?.items ?? [];
  const categories = [...new Set(items.map((i) => i.category))];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Menu"
        description="Dishes and prices your waiters bill from. A price change applies to new bills only; issued bills keep their prices."
        action={
          <Button onClick={() => setEditing('new')}>
            <IconPlus className="h-4 w-4" /> Add dish
          </Button>
        }
      />
      <ErrorAlert error={toggle.error} />
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorAlert error={q.error} />
      ) : items.length === 0 ? (
        <Empty>No dishes yet. Add your first dish so waiters can bill from the menu.</Empty>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {categories.map((c) => (
            <Card key={c}>
              <CardHeader title={c} description={`${items.filter((i) => i.category === c).length} dishes`} />
              <ul className="divide-y divide-slate-100">
                {items
                  .filter((i) => i.category === c)
                  .map((m) => (
                    <li key={m.id} className="flex items-center gap-3 px-5 py-3">
                      <div className="min-w-0 flex-1">
                        <p className={m.isActive ? 'font-medium text-slate-900' : 'font-medium text-slate-400 line-through'}>{m.name}</p>
                        <p className="text-sm tabular-nums text-slate-500">{formatMoney(m.price)}</p>
                      </div>
                      {!m.isActive && <Badge>Hidden</Badge>}
                      <Switch
                        checked={m.isActive}
                        onChange={() => toggle.mutate(m)}
                        label={m.isActive ? `Hide ${m.name} from the menu` : `Show ${m.name} on the menu`}
                      />
                      <Button size="sm" variant="ghost" onClick={() => setEditing(m)}>
                        Edit
                      </Button>
                    </li>
                  ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
      {editing && <DishDialog item={editing === 'new' ? null : editing} categories={categories} onClose={() => setEditing(null)} />}
    </div>
  );
}

function DishDialog({ item, categories, onClose }: { item: MenuItem | null; categories: string[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState({ name: item?.name ?? '', category: item?.category ?? categories[0] ?? 'Mains', price: item?.price ?? '' });
  const save = useMutation({
    mutationFn: () =>
      item
        ? api(`/admin/menu/${item.id}`, { method: 'PATCH', body: { ...v, price: v.price.trim() } })
        : api('/admin/menu', { method: 'POST', body: { ...v, price: v.price.trim() } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['menu'] });
      onClose();
    },
  });
  const valid = v.name.trim() && v.category.trim() && /^\d{1,10}(\.\d{1,2})?$/.test(v.price.trim()) && Number(v.price) > 0;
  return (
    <Dialog
      open
      onClose={onClose}
      title={item ? `Edit ${item.name}` : 'Add dish'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!valid} loading={save.isPending} onClick={() => save.mutate()}>
            {item ? 'Save' : 'Add dish'}
          </Button>
        </>
      }
    >
      <Field label="Dish name" htmlFor="dish-name">
        <Input id="dish-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="e.g. Paneer Tikka" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Category" htmlFor="dish-category">
          <Input id="dish-category" list="dish-categories" value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })} />
          <datalist id="dish-categories">
            {[...new Set([...categories, ...SUGGESTED])].map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </Field>
        <Field label="Price (₹, before GST)" htmlFor="dish-price">
          <Input
            id="dish-price"
            inputMode="decimal"
            value={v.price}
            onChange={(e) => setV({ ...v, price: e.target.value })}
            placeholder="280.00"
          />
        </Field>
      </div>
      <ErrorAlert error={save.error} />
    </Dialog>
  );
}
