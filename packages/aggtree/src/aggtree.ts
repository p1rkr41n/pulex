import * as reltab from "reltab";
import { Path } from "./PathTree";
import {
  DataSourceConnection,
  QueryExp,
  Schema,
} from "reltab"; // eslint-disable-line

export * from "./PathTree";

const { constVal } = reltab;
const PATHSEP = "#";
const ENCPATHSEP = "%23";
/*
 *  We used to use encodeURIComponent, but this isn't readily available on
 *  SQLite and we need to use the same encoding in both places so that
 *  path sort order works out correctly.
 *
 *  We'll do this much simpler string encoding that escapes % chars and PATHSEP.
 *  Can still be decoded with decodeURIComponent.
 */

const simpleStringEncode = (str?: string | null): string | undefined | null => {
  if (str == null) {
    return null;
  }

  return str.replace("%", "%25").replace(PATHSEP, ENCPATHSEP);
};

export const encodePath = (path: Path): string => {
  // const eps = path.map(encodeURIComponent)
  const eps = path.map(simpleStringEncode);
  const ret = PATHSEP + eps.join(PATHSEP);
  return ret;
};
export const decodePath = (pathStr: string): Path => {
  pathStr = pathStr.slice(1); // drop leading PATHSEP

  const eps = pathStr.length > 0 ? pathStr.split(PATHSEP) : [];
  const path = eps.map(decodeURIComponent);
  return path;
};

export const getBaseSchema = (
  rt: DataSourceConnection,
  baseQuery: QueryExp,
  showRecordCount = true
): Promise<Schema> => {
  // add a count column and do the usual SQL where 1=0 trick:
  let schemaQuery = baseQuery.filter(reltab.and().eq(constVal(1), constVal(0)));
  if (showRecordCount) {
    schemaQuery = schemaQuery.extend("Rec", constVal(1));
  }

  const schemap = rt.evalQuery(schemaQuery);
  return schemap.then((schemaRes) => schemaRes.schema);
};
