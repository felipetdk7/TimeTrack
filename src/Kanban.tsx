import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import type { Task } from './data/store';

type Status = Task['status'];

type DropTarget = {
  status: Status;
  index: number;
  overId: string;
};

const columns: { status: Status; label: string }[] = [
  { status: 'To do', label: 'Por hacer' },
  { status: 'In progress', label: 'En progreso' },
  { status: 'Done', label: 'Terminadas' },
];

export function sortTasksByPosition(
  tasks: Task[],
  order: Record<string, number>
): Task[] {
  return tasks
    .map((task, index) => ({ task, index }))
    .sort((a, b) => {
      const pa = Object.prototype.hasOwnProperty.call(order, a.task.id)
        ? order[a.task.id]
        : undefined;
      const pb = Object.prototype.hasOwnProperty.call(order, b.task.id)
        ? order[b.task.id]
        : undefined;
      if (pa !== undefined && pb !== undefined && pa !== pb) return pa - pb;
      if (pa !== undefined && pb === undefined) return -1;
      if (pa === undefined && pb !== undefined) return 1;
      return a.index - b.index;
    })
    .map(({ task }) => task);
}

function statusLabel(status: unknown) {
  return columns.find((column) => column.status === status)?.label || '';
}

function isInteractive(target: EventTarget | null) {
  return (
    target instanceof Element &&
    Boolean(target.closest('button, select, input, textarea, a, [data-no-drag]'))
  );
}

function reducedMotion() {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function KanbanColumn({
  status,
  label,
  count,
  highlighted,
  children,
}: {
  status: Status;
  label: string;
  count: number;
  highlighted: boolean;
  children: ReactNode;
}) {
  const { setNodeRef, active } = useDroppable({ id: status });
  return (
    <section
      ref={setNodeRef}
      aria-label={label}
      data-kanban-column={status}
      className={
        'bg-slate-100/80 rounded-xl p-4 border flex flex-col shrink-0 w-[85%] max-w-[380px] sm:w-[360px] lg:w-auto lg:max-w-none h-[calc(100dvh-230px)] min-h-[420px] max-h-[760px] transition-colors ' +
        (active && highlighted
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
      <div
        data-kanban-list
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-3 pr-1"
      >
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
  insertion,
  shift = 0,
}: {
  task: Task;
  canMove: boolean;
  children: ReactNode;
  insertion?: 'before' | 'after' | null;
  shift?: number;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    isDragging,
    transform,
    transition,
  } = useSortable({
    id: task.id,
    disabled: { draggable: !canMove, droppable: false },
    data: { status: task.status },
    transition: reducedMotion() ? null : { duration: 200, easing: 'ease' },
  });

  const applied = shift
    ? { x: 0, y: shift, scaleX: 1, scaleY: 1 }
    : transform;

  return (
    <div
      ref={setNodeRef}
      data-kanban-task={task.id}
      style={{
        transform: CSS.Translate.toString(applied),
        transition: reducedMotion()
          ? undefined
          : transition || 'transform 200ms ease',
      }}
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
      {insertion && (
        <div
          aria-hidden="true"
          data-kanban-insertion={insertion}
          className={
            'pointer-events-none absolute left-0 right-0 h-1 rounded-full bg-emerald-500 ' +
            (insertion === 'before' ? '-top-2' : '-bottom-2')
          }
        />
      )}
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
  onReorder,
  renderCard,
}: {
  tasks: Task[];
  canMove: (task: Task) => boolean;
  onMove: (task: Task, status: Status) => void;
  onReorder?: (task: Task, status: Status, orderedTaskIds: string[]) => void;
  renderCard: (task: Task) => ReactNode;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const [activeHeight, setActiveHeight] = useState(0);
  const targetRef = useRef<DropTarget | null>(null);
  const keyboardRef = useRef<DropTarget | null>(null);
  const keyboardMode = useRef(false);
  const focusAfterMove = useRef<string | null>(null);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;

  const columnTasks = (status: Status) =>
    tasksRef.current.filter((task) => task.status === status);

  const rememberTarget = (next: DropTarget | null) => {
    const prev = targetRef.current;
    if (
      prev?.status === next?.status &&
      prev?.index === next?.index &&
      prev?.overId === next?.overId
    ) {
      return;
    }
    targetRef.current = next;
    setTarget(next);
  };

  const makeTarget = (
    active: Task,
    status: Status,
    index: number
  ): DropTarget => {
    const list = columnTasks(status);
    if (active.status === status) {
      const safe = Math.max(0, Math.min(index, list.length - 1));
      return { status, index: safe, overId: list[safe]?.id || status };
    }
    const safe = Math.max(0, Math.min(index, list.length));
    return {
      status,
      index: safe,
      overId: safe < list.length ? list[safe].id : status,
    };
  };

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 180, tolerance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: (event, args) => {
        if (
          !['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(
            event.code
          )
        ) {
          return;
        }
        event.preventDefault();
        const active = tasksRef.current.find((task) => task.id === args.active);
        if (!active) return;
        const current =
          keyboardRef.current ||
          makeTarget(
            active,
            active.status,
            columnTasks(active.status).findIndex((task) => task.id === active.id)
          );
        let status = current.status;
        let index = current.index;
        if (event.code === 'ArrowUp') index--;
        if (event.code === 'ArrowDown') index++;
        if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
          const columnIndex = columns.findIndex((c) => c.status === status);
          const nextIndex =
            columnIndex + (event.code === 'ArrowRight' ? 1 : -1);
          if (nextIndex >= 0 && nextIndex < columns.length) {
            status = columns[nextIndex].status;
          }
        }
        const next = makeTarget(active, status, index);
        keyboardRef.current = next;

        const rect =
          args.context.droppableRects.get(next.overId) ||
          args.context.droppableRects.get(status);
        const columnRect = args.context.droppableRects.get(status);
        if (!rect || !columnRect) return;
        const dragging = args.context.collisionRect;
        let y = rect.top + rect.height / 2 - (dragging?.height || 0) / 2;
        if (next.overId === status) {
          const list = columnTasks(status);
          const last = list[list.length - 1];
          const lastRect = last
            ? args.context.droppableRects.get(last.id)
            : undefined;
          y = lastRect
            ? lastRect.bottom + 12
            : columnRect.top + 72;
        }
        const container = args.context.droppableContainers.get(status)?.node
          .current;
        const scroller = container?.querySelector('[data-kanban-list]');
        if (scroller instanceof HTMLElement) {
          const bounds = scroller.getBoundingClientRect();
          if (y < bounds.top) scroller.scrollTop -= bounds.top - y + 12;
          else if (y + (dragging?.height || 0) > bounds.bottom) {
            scroller.scrollTop +=
              y + (dragging?.height || 0) - bounds.bottom + 12;
          }
          scroller
            .closest('[data-kanban-column]')
            ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        return {
          x: columnRect.left + columnRect.width / 2 - (dragging?.width || 0) / 2,
          y: Math.max(
            columnRect.top,
            Math.min(y, columnRect.bottom - Math.min(dragging?.height || 0, columnRect.height))
          ),
        };
      },
    })
  );

  const collisionDetection: CollisionDetection = (args) => {
    const active = tasksRef.current.find((task) => task.id === args.active.id);
    if (!active) return [];

    if (keyboardMode.current || !args.pointerCoordinates) {
      const initial = makeTarget(
        active,
        active.status,
        columnTasks(active.status).findIndex((task) => task.id === active.id)
      );
      const next = keyboardRef.current || initial;
      rememberTarget(next);
      return [
        { id: next.overId },
        ...(next.overId !== next.status ? [{ id: next.status }] : []),
      ];
    }

    const pointer = args.pointerCoordinates;
    const column = columns.find(({ status }) => {
      const rect = args.droppableRects.get(status);
      return (
        rect &&
        pointer.x >= rect.left &&
        pointer.x <= rect.right &&
        pointer.y >= rect.top &&
        pointer.y <= rect.bottom
      );
    });
    if (!column) {
      rememberTarget(null);
      return [];
    }

    const status = column.status;
    const list = columnTasks(status);
    let index = 0;

    if (list.length > 0) {
      const container = args.droppableContainers.find(
        (item) => item.id === status
      )?.node.current;
      const listBounds = container
        ?.querySelector('[data-kanban-list]')
        ?.getBoundingClientRect();
      const aboveList = Boolean(listBounds && pointer.y < listBounds.top);
      const cards = list
        .map((task, i) => ({ task, i, rect: args.droppableRects.get(task.id) }))
        .filter((card) => Boolean(card.rect));

      if (aboveList) {
        // Dropping on the header places the card before the first visible card.
        const visible = cards.find(
          (card) => card.rect!.bottom > (listBounds?.top || 0)
        );
        index = visible?.i || 0;
      } else if (active.status === status) {
        let best = cards[0];
        let bestDistance = Infinity;
        for (const card of cards) {
          const rect = card.rect!;
          const distance =
            pointer.y < rect.top
              ? rect.top - pointer.y
              : pointer.y > rect.bottom
              ? pointer.y - rect.bottom
              : 0;
          if (distance < bestDistance) {
            best = card;
            bestDistance = distance;
          }
        }
        index = best ? best.i : 0;
      } else {
        index = list.length;
        for (const card of cards) {
          const rect = card.rect!;
          if (pointer.y < rect.top + rect.height / 2) {
            index = card.i;
            break;
          }
        }
      }
    }

    const next = makeTarget(active, status, index);
    rememberTarget(next);
    return [
      { id: next.overId },
      ...(next.overId !== status ? [{ id: status }] : []),
    ];
  };

  const activeTask = tasks.find((task) => task.id === activeId);
  const taskName = (id: unknown) =>
    tasksRef.current.find((task) => task.id === id)?.name || 'Tarea';

  const resetDrag = () => {
    setActiveId(null);
    rememberTarget(null);
    keyboardRef.current = null;
  };

  useEffect(() => {
    const id = focusAfterMove.current;
    if (!id) return;
    focusAfterMove.current = id;
    const restore = () => {
      const card = Array.from(
        document.querySelectorAll<HTMLElement>('[data-kanban-task]')
      ).find((element) => element.dataset.kanbanTask === id);
      const button = card?.querySelector<HTMLButtonElement>(
        'button[aria-label^="Arrastrar tarea:"]'
      );
      if (
        button &&
        (document.activeElement === document.body ||
          !document.activeElement)
      ) {
        button.focus({ preventScroll: true });
      }
    };
    const timerId = window.setTimeout(() => {
      restore();
      focusAfterMove.current = null;
    }, 50);
    return () => window.clearTimeout(timerId);
  }, [tasks]);

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      accessibility={{
        screenReaderInstructions: {
          draggable:
            'Pulsa espacio o Enter para tomar la tarea. Usa las flechas arriba y abajo para cambiar su orden, izquierda y derecha para cambiar de columna, espacio o Enter para soltarla y Escape para cancelar.',
        },
        announcements: {
          onDragStart: ({ active }) => 'Tomaste la tarea ' + taskName(active.id) + '.',
          onDragOver: ({ active, over }) => {
            const current = targetRef.current;
            return over && current
              ? taskName(active.id) +
                  ' está en ' +
                  statusLabel(current.status) +
                  ', posición ' +
                  (current.index + 1) +
                  '.'
              : undefined;
          },
          onDragEnd: ({ active, over }) => {
            const current = targetRef.current;
            return over && current
              ? 'Soltaste ' +
                  taskName(active.id) +
                  ' en ' +
                  statusLabel(current.status) +
                  ', posición ' +
                  (current.index + 1) +
                  '.'
              : 'Movimiento cancelado.';
          },
          onDragCancel: () => 'Movimiento cancelado.',
        },
      }}
      onDragStart={({ active, activatorEvent }) => {
        const task = tasksRef.current.find((t) => t.id === active.id);
        keyboardMode.current =
          typeof KeyboardEvent !== 'undefined' &&
          activatorEvent instanceof KeyboardEvent;
        keyboardRef.current = null;
        setActiveId(String(active.id));
        setActiveHeight(active.rect.current.initial?.height || 0);
        if (task) {
          rememberTarget(
            makeTarget(
              task,
              task.status,
              columnTasks(task.status).findIndex((t) => t.id === task.id)
            )
          );
        }
      }}
      onDragCancel={resetDrag}
      onDragEnd={({ active, over }) => {
        const destination = targetRef.current;
        const wasKeyboard = keyboardMode.current;
        resetDrag();
        if (!over || !destination) return;
        const task = tasksRef.current.find((t) => t.id === active.id);
        if (!task || !canMove(task)) return;

        const list = columnTasks(destination.status).map((t) => t.id);
        let ordered: string[];
        if (task.status === destination.status) {
          const from = list.indexOf(task.id);
          if (from < 0 || from === destination.index) return;
          ordered = arrayMove(list, from, destination.index);
        } else {
          ordered = list.filter((id) => id !== task.id);
          ordered.splice(
            Math.max(0, Math.min(destination.index, ordered.length)),
            0,
            task.id
          );
          if (wasKeyboard) focusAfterMove.current = task.id;
        }

        if (onReorder) onReorder(task, destination.status, ordered);
        else if (task.status !== destination.status) {
          onMove(task, destination.status);
        }
      }}
    >
      <p className="text-xs text-slate-500 mb-3">
        Arrastra las tarjetas para ordenarlas o moverlas entre columnas, o usa el selector de estado.
        En pantallas táctiles, mantén presionada la tarjeta para moverla.
      </p>
      <div
        className="flex gap-4 overflow-x-auto pb-2 lg:grid lg:grid-cols-3 lg:gap-6 lg:overflow-visible"
        data-kanban-board
      >
        {columns.map(({ status, label }) => {
          const statusTasks = tasks.filter((task) => task.status === status);
          const cross =
            activeTask && target && target.status === status &&
            activeTask.status !== status
              ? target
              : null;
          return (
            <KanbanColumn
              key={status}
              status={status}
              label={label}
              count={statusTasks.length}
              highlighted={target?.status === status}
            >
              <SortableContext
                items={statusTasks.map((task) => task.id)}
                strategy={verticalListSortingStrategy}
              >
                {statusTasks.map((task, index) => {
                  let insertion: 'before' | 'after' | null = null;
                  if (cross) {
                    if (index === cross.index) insertion = 'before';
                    else if (
                      cross.index === statusTasks.length &&
                      index === statusTasks.length - 1
                    ) {
                      insertion = 'after';
                    }
                  }
                  return (
                    <KanbanCard
                      key={task.id}
                      task={task}
                      canMove={canMove(task)}
                      insertion={insertion}
                      shift={
                        cross && index >= cross.index
                          ? (activeHeight || 100) + 12
                          : 0
                      }
                    >
                      {renderCard(task)}
                    </KanbanCard>
                  );
                })}
              </SortableContext>
            </KanbanColumn>
          );
        })}
      </div>
      {typeof document !== 'undefined' &&
        createPortal(
          <DragOverlay dropAnimation={reducedMotion() ? null : undefined}>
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
