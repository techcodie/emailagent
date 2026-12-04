/** A table on desktop that turns into a list of cards on phones, so nothing scrolls sideways. */
import type { ComponentChildren } from 'preact';
import { useIsDesktop } from '../lib/hooks.js';
import { navigate } from '../lib/router.js';

export interface Column<T> {
  key: string;
  header: string;
  cell: (row: T) => ComponentChildren;
  /** Right-aligned numbers. */
  numeric?: boolean;
  /** Left out of the phone card (the card's title already shows it, or it is a detail). */
  hideOnPhone?: boolean;
}

export interface DataTableProps<T> {
  label: string;
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string | number;
  /** Makes each row open a page. */
  rowHref?: (row: T) => string;
  /** The phone card's title; defaults to the first column. */
  cardTitle?: (row: T) => ComponentChildren;
}

export function DataTable<T>(props: DataTableProps<T>) {
  const desktop = useIsDesktop();
  const first = props.columns[0];
  if (!desktop) {
    return (
      <div class="table-cards" role="list" aria-label={props.label}>
        {props.rows.map((row) => {
          const content = (
            <>
              <div class="table-card-title">{props.cardTitle ? props.cardTitle(row) : first?.cell(row)}</div>
              {props.columns.slice(props.cardTitle ? 0 : 1).filter((c) => !c.hideOnPhone).map((c) => (
                <div key={c.key} class="table-card-row">
                  <span>{c.header}</span>
                  <span>{c.cell(row)}</span>
                </div>
              ))}
            </>
          );
          const href = props.rowHref?.(row);
          return href ? (
            <div key={props.rowKey(row)} role="listitem">
              <a class="table-card" href={href} onClick={(e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); navigate(href); } }}>
                {content}
              </a>
            </div>
          ) : (
            <div key={props.rowKey(row)} role="listitem" class="table-card">
              {content}
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div class="table-wrap">
      <table class="table" aria-label={props.label}>
        <thead>
          <tr>
            {props.columns.map((c) => (
              <th key={c.key} scope="col" class={c.numeric ? 'num' : undefined}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row) => {
            const href = props.rowHref?.(row);
            return (
              <tr key={props.rowKey(row)} class={href ? 'clickable' : undefined} onClick={href ? (e) => { if (!(e.target instanceof Element && e.target.closest('a, button, input, label'))) navigate(href); } : undefined}>
                {props.columns.map((c, i) => (
                  <td key={c.key} class={c.numeric ? 'num' : undefined}>
                    {i === 0 && href ? (
                      <a href={href} onClick={(e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); navigate(href); } }}>
                        {c.cell(row)}
                      </a>
                    ) : (
                      c.cell(row)
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
