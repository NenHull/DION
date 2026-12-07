// Typical use of the API with the types. Checked by `tsc` in CI
// (types/tsconfig.json); not published as code.
import DION, {
  parse, parseValue, stringify, validate, parseTable, toGBNF, validateModel, createNonce,
  createReplayGuard, signHMAC, DionSyntaxError, DionLimitError, ERROR_CODES, dxb,
  type DionDocument, type DionModel, type DionErrorCode,
} from 'dion-notation';
import * as core from 'dion-notation/core';

interface User { id: number; name: string; active: boolean | null }

const doc: DionDocument<{ users: User[] }> = parse<{ users: User[] }>('@Table[users] #id | $name | ?active\n1 | Ana | 1\n');
const first: number = doc.data.users[0].id;
const data = parseValue<{ cfg: { port: number } }>(new Uint8Array([64]));
const port: number = data.cfg.port;

const text: string = stringify({ users: [{ id: 1, name: 'Ana', active: true }] }, { profile: 'llm' });
const canonical: string = DION.stringify(doc, { propertyOrder: 'sorted' });

const r = validate(text, { limits: { maxTableRows: 10 } });
if (!r.valid) console.log(r.errors[0].message);

const columns = parseTable(text, { columnar: 'typed' });
const n: number = columns.users.length;

try {
  parse('@Struct[s]\n\t$a = 1\n');
} catch (err) {
  if (err instanceof DionSyntaxError) {
    const code: DionErrorCode = err.code;
    console.log(code, err.line, err.column, err.format());
  } else if (err instanceof DionLimitError) {
    console.log(err.limit, err.actual);
  }
}
const tab: 'TAB_IN_INDENT' = ERROR_CODES.TAB_IN_INDENT;

const model = parse('@Model[U]\n$name\n').data.__model__U as DionModel;
const grammar: string = toGBNF(model, { as: 'table', maxRows: 5 });
const ok: boolean = validateModel({ name: 'a' }, model).valid;

const nonce = createNonce();
const guard = createReplayGuard({ maxAgeMs: 60_000 });
guard.check({ metadata: { nonce }, data: {} });
const hash: Promise<string> = signHMAC(doc, 'secret', 'sha256');

const bin: Uint8Array = dxb.encodeV3([{ a: 1 }]);
const rows = dxb.decode(bin).rows;

const fromCore: string = core.stringify(core.parse('@Table[t] #a\n1\n'));
console.log(fromCore, first, port, canonical, n, tab, grammar, ok, hash, rows, DION.version, DION.isNativeAvailable());
