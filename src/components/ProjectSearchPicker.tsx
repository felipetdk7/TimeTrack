import { useState } from 'react';

export type PickerProject = { id: string; name: string; client: string; active: boolean };

export function ProjectSearchPicker({
  projects,
  value,
  onChange,
  placeholder = 'Buscar proyecto o cliente…',
  className,
}: {
  projects: PickerProject[];
  value: string;
  onChange: (projectId: string) => void;
  placeholder?: string;
  className?: string;
}) {
  const selected = projects.find((p) => p.id === value) || null;
  const labelOf = (p: PickerProject) => p.name + ' · ' + p.client;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const normText = (v: string) =>
    v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const terms = normText(query).split(/\s+/).filter(Boolean);
  const filtered = projects
    .filter((p) => p.active)
    .filter((p) => {
      const hay = normText(p.name + ' ' + p.client);
      return terms.every((t) => hay.includes(t));
    })
    .slice(0, 60);

  return (
    <div className={className ? 'relative min-w-0 ' + className : 'relative w-full sm:w-72 min-w-0'}>
      <input
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-label="Proyecto"
        value={open ? query : selected ? labelOf(selected) : ''}
        placeholder={selected ? labelOf(selected) : placeholder}
        onFocus={() => {
          setQuery('');
          setOpen(true);
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
          if (e.key === 'Enter' && filtered.length > 0) {
            e.preventDefault();
            onChange(filtered[0].id);
            setOpen(false);
          }
        }}
        className="w-full h-8 text-[13px] border border-slate-300 rounded-md px-2.5 pr-6 bg-white text-slate-800 focus:outline-none focus:border-emerald-600"
      />
      {selected && !open && (
        <button
          type="button"
          aria-label="Quitar proyecto"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onChange('')}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 text-xs px-1 cursor-pointer"
        >
          ×
        </button>
      )}
      {open && (
        <ul className="absolute z-30 mt-1 max-h-60 w-full min-w-[16rem] overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
          {filtered.length === 0 ? (
            <li className="px-3 py-2 text-xs text-slate-500">Sin resultados</li>
          ) : (
            filtered.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    onChange(p.id);
                    setOpen(false);
                  }}
                  className={'w-full text-left px-3 py-1.5 text-xs hover:bg-emerald-50 cursor-pointer ' + (p.id === value ? 'bg-emerald-50 text-emerald-800 font-semibold' : 'text-slate-700')}
                >
                  {labelOf(p)}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
