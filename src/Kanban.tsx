import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
} from '@dnd-kit/core';
import { GripVertical } from 'lucide-react';
import type { Task } from './data/store';

type Status = Task['status'];

const columns: { status: Status; label: string }[] = [
  { status: 'To do', label: 'Por hacer' },
  { status: 'In progress', label: 'En progreso' },
  { status: 'Done', label: 'Terminadas' },
];

function statusLabel(id: unknown) {
  return columns.find((column) => column.status === id)?.label || '';
}

const collisionDetection: CollisionDetection = (args) => {
  if (args.pointerCoordinates) return pointerWithin(args);
  return closestCenter(args);
};

function isInteractive(target: EventTarget | null) {
  return (
    target instanceof Element &&
    Boolean(target.closest('button, select, input, textarea, a, [data-no-drag]'))
  );
}

function KanbanColumn({
  status,
  label,
  count,
  children,
}: {
  status: Status;
  label: string;
  count: number;
  children: ReactNode;
}) {
  const { setNodeRef, isOver, active } = useDroppable({ id: status });
  return (
    <section
      ref={setNodeRef}
      aria-label={label}
      data-kanban-column={status}
      className={
        'bg-slate-100/80 rounded-xl p-4 border flex flex-col shrink-0 w-[85%] max-w-[380px] sm:w-[360px] lg:w-auto lg:max-w-none h-[calc(100dvh-230px)] min-h-[420px] max-h-[760px] transition-colors ' +
        (isOver
          ? 'border-emerald-500 bg-emerald-50 ring-2 ring-emerald-300'
          : active
          ? 'border-slate-300'
          : 'border-slate-200')
      }
    >
      <div className="flex justify-between items-center pb-3 border-b border-slate-200 mb-4 shrink-0">
        <span className="text-sm font-bold text-slate-800">{label}</span>
        <span className="font-mono tabular-nums text-xs text-slate-600 font-semibold">
          {count}
        </span>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-3 pr-1">
        {children}
        {count === 0 && (
          <div className="bg-white rounded-lg p-6 text-center border border-dashed border-slate-200">
            <p className="text-xs text-slate-400">No hay tareas en este estado</p>
          </div>
        )}
      </div>
    </section>
  );
}

export function KanbanCard({
  task,
  canMove,
  children,
}: {
  task: Task;
  canMove: boolean;
  children: ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    isDragging,
  } = useDraggable({ id: task.id, disabled: !canMove });

  return (
    <div
      ref={setNodeRef}
      data-kanban-task={task.id}
      onMouseDown={(e) => {
        if (!isInteractive(e.target)) listeners?.onMouseDown?.(e);
      }}
      onTouchStart={(e) => {
        if (!isInteractive(e.target)) listeners?.onTouchStart?.(e);
      }}
      className={
        'relative bg-white rounded-lg p-4 border border-slate-200 flex flex-col justify-between gap-3 select-none [-webkit-touch-callout:none] ' +
        (canMove ? 'cursor-grab active:cursor-grabbing ' : '') +
        (isDragging ? 'opacity-40' : '')
      }
    >
      {canMove && (
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          onMouseDown={listeners?.onMouseDown as React.MouseEventHandler<HTMLButtonElement> | undefined}
          onTouchStart={listeners?.onTouchStart as React.TouchEventHandler<HTMLButtonElement> | undefined}
          onKeyDown={listeners?.onKeyDown as React.KeyboardEventHandler<HTMLButtonElement> | undefined}
          aria-label={'Arrastrar tarea: ' + task.name}
          title="Arrastrar tarea"
          className="absolute top-2 right-2 p-1 text-slate-400 hover:text-slate-700 cursor-grab touch-none rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
        >
          <GripVertical className="w-4 h-4" />
        </button>
      )}
      {children}
    </div>
  );
}

export function KanbanBoard({
  tasks,
  canMove,
  onMove,
  renderCard,
}: {
  tasks: Task[];
  canMove: (task: Task) => boolean;
  onMove: (task: Task, status: Status) => void;
  renderCard: (task: Task) => ReactNode;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 180, tolerance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: (event, args) => {
        const current = args.context.over?.id ??
          tasks.find((task) => task.id === args.context.active?.id)?.status;
        const index = columns.findIndex((column) => column.status === current);
        let next = index;
        if (event.code === 'ArrowRight' || event.code === 'ArrowDown') next++;
        else if (event.code === 'ArrowLeft' || event.code === 'ArrowUp') next--;
        else return;
        event.preventDefault();
        next = Math.max(0, Math.min(columns.length - 1, next));
        const rect = args.context.droppableRects.get(columns[next].status);
        if (!rect) return;
        const dragging = args.context.collisionRect;
        return {
          x: rect.left + rect.width / 2 - (dragging?.width || 0) / 2,
          y: rect.top + rect.height / 2 - (dragging?.height || 0) / 2,
        };
      },
    })
  );

  const activeTask = tasks.find((task) => task.id === activeId);
  const taskName = (id: unknown) =>
    tasks.find((task) => task.id === id)?.name || 'Tarea';

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      accessibility={{
        screenReaderInstructions: {
          draggable:
            'Pulsa espacio o Enter para tomar la tarea. Usa las flechas para cambiar de columna, espacio o Enter para soltarla y Escape para cancelar.',
        },
        announcements: {
          onDragStart: ({ active }) => 'Tomaste la tarea ' + taskName(active.id) + '.',
          onDragOver: ({ active, over }) =>
            over
              ? taskName(active.id) + ' está sobre ' + statusLabel(over.id) + '.'
              : undefined,
          onDragEnd: ({ active, over }) =>
            over
              ? 'Soltaste ' + taskName(active.id) + ' en ' + statusLabel(over.id) + '.'
              : 'Movimiento cancelado.',
          onDragCancel: () => 'Movimiento cancelado.',
        },
      }}
      onDragStart={({ active }) => setActiveId(String(active.id))}
      onDragCancel={() => setActiveId(null)}
      onDragEnd={({ active, over }) => {
        setActiveId(null);
        if (!over) return;
        const task = tasks.find((t) => t.id === active.id);
        const column = columns.find((c) => c.status === over.id);
        if (task && column && task.status !== column.status) {
          onMove(task, column.status);
        }
      }}
    >
      <p className="text-xs text-slate-500 mb-3">
        Arrastra las tarjetas entre columnas o usa el selector de estado.
        En pantallas táctiles, mantén presionada la tarjeta para moverla.
      </p>
      <div
        className="flex gap-4 overflow-x-auto pb-2 lg:grid lg:grid-cols-3 lg:gap-6 lg:overflow-visible"
        data-kanban-board
      >
        {columns.map(({ status, label }) => {
          const statusTasks = tasks.filter((task) => task.status === status);
          return (
            <KanbanColumn
              key={status}
              status={status}
              label={label}
              count={statusTasks.length}
            >
              {statusTasks.map((task) => (
                <KanbanCard key={task.id} task={task} canMove={canMove(task)}>
                  {renderCard(task)}
                </KanbanCard>
              ))}
            </KanbanColumn>
          );
        })}
      </div>
      {typeof document !== 'undefined' &&
        createPortal(
          <DragOverlay dropAnimation={null}>
            {activeTask ? (
              <div className="bg-white rounded-lg p-4 border border-emerald-400 shadow-xl cursor-grabbing">
                <h4 className="text-sm font-bold text-slate-900 leading-tight">
                  {activeTask.name}
                </h4>
              </div>
            ) : null}
          </DragOverlay>,
          document.body
        )}
    </DndContext>
  );
}
