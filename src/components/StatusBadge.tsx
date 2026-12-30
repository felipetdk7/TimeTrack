import { AlertTriangle, Check, Clock, EyeOff, HelpCircle, Link2, Lock, Search } from 'lucide-react';

export type StatusKind =
  | 'registrado'
  | 'registro-previo'
  | 'pendiente'
  | 'posible'
  | 'sin-coincidencia'
  | 'descartado'
  | 'bloqueado'
  | 'revisa';

const META: Record<StatusKind, { label: string; Icon: typeof Check }> = {
  registrado: { label: 'Registrado', Icon: Check },
  'registro-previo': { label: 'Registro previo', Icon: Link2 },
  pendiente: { label: 'Pendiente', Icon: Clock },
  posible: { label: 'Posible registro previo', Icon: HelpCircle },
  'sin-coincidencia': { label: 'Sin coincidencia', Icon: Search },
  descartado: { label: 'Descartado', Icon: EyeOff },
  bloqueado: { label: 'Bloqueado', Icon: Lock },
  revisa: { label: 'Revisa', Icon: AlertTriangle },
};

export function StatusBadge({ kind, title }: { kind: StatusKind; title?: string }) {
  const { label, Icon } = META[kind];
  const dashed = kind === 'registro-previo' || kind === 'posible';
  return (
    <span
      className={'tt-badge tt-badge-' + kind + (dashed ? ' tt-badge-dashed' : '')}
      data-status-badge={kind}
      title={title ?? (kind === 'registro-previo' ? 'Registrado (registro previo)' : label)}
    >
      <Icon className="tt-badge-icon" aria-hidden="true" />
      <span className={kind === 'descartado' ? 'line-through' : undefined}>{label}</span>
    </span>
  );
}

export function OverEstimate({ hours }: { hours: number }) {
  const value = Math.round(hours * 10) / 10;
  return <span className="tt-over">Excedido en {value} h</span>;
}
