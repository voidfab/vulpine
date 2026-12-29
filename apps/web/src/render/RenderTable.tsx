// `table.v1` — plain-text cells under column headers. Pure: no
// hooks (see BarChart).
import type { TableSpec } from '@voidfab/vulpine-protocol';
import { cleanDisplayText } from '../displaySanitize';

export function RenderTable({ spec }: { spec: TableSpec }) {
  return <table className="renderTable" data-kind="table.v1">
    <thead><tr>{spec.columns.map((column, index) => <th key={index} scope="col">{cleanDisplayText(column)}</th>)}</tr></thead>
    <tbody>{spec.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c}>{cleanDisplayText(cell)}</td>)}</tr>)}</tbody>
  </table>;
}
