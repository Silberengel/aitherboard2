export interface BoardEntry {
  tag: string;
  description: string;
}

type Token =
  | { type: 'term'; value: string }
  | { type: 'not' }
  | { type: 'and' }
  | { type: 'or' }
  | { type: 'lparen' }
  | { type: 'rparen' };

function boardText(board: BoardEntry): string {
  return `${board.tag} ${board.description}`;
}

function matchesTerm(text: string, term: string): boolean {
  if (term.includes('*')) {
    const pattern = term.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(pattern, 'i').test(text);
  }
  return text.toLowerCase().includes(term.toLowerCase());
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  const re = /\(|\)|\bAND\b|\bOR\b|!|\S+/gi;
  let match: RegExpExecArray | null;

  while ((match = re.exec(input)) !== null) {
    const raw = match[0];
    const upper = raw.toUpperCase();
    if (raw === '(') tokens.push({ type: 'lparen' });
    else if (raw === ')') tokens.push({ type: 'rparen' });
    else if (upper === 'AND') tokens.push({ type: 'and' });
    else if (upper === 'OR') tokens.push({ type: 'or' });
    else if (raw === '!') tokens.push({ type: 'not' });
    else tokens.push({ type: 'term', value: raw });
  }

  return tokens;
}

type Evaluator = (board: BoardEntry) => boolean;

class BoardSearchParser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): Evaluator {
    if (this.tokens.length === 0) return () => true;
    const expr = this.parseOr();
    if (this.pos < this.tokens.length) {
      throw new Error('Unexpected tokens');
    }
    return expr;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(): Token {
    const token = this.tokens[this.pos];
    if (!token) throw new Error('Unexpected end of query');
    this.pos++;
    return token;
  }

  private parseOr(): Evaluator {
    let left = this.parseAnd();
    while (this.peek()?.type === 'or') {
      this.consume();
      const right = this.parseAnd();
      const prev = left;
      left = (board) => prev(board) || right(board);
    }
    return left;
  }

  private parseAnd(): Evaluator {
    let left = this.parseNot();
    while (this.isPrimaryStart(this.peek()) || this.peek()?.type === 'and') {
      if (this.peek()?.type === 'and') this.consume();
      const right = this.parseNot();
      const prev = left;
      left = (board) => prev(board) && right(board);
    }
    return left;
  }

  private parseNot(): Evaluator {
    if (this.peek()?.type === 'not') {
      this.consume();
      const inner = this.parseNot();
      return (board) => !inner(board);
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Evaluator {
    const token = this.peek();
    if (token?.type === 'lparen') {
      this.consume();
      const inner = this.parseOr();
      if (this.consume().type !== 'rparen') throw new Error('Expected )');
      return inner;
    }
    if (token?.type === 'term') {
      this.consume();
      const term = token.value;
      return (board) => matchesTerm(boardText(board), term);
    }
    throw new Error('Expected search term');
  }

  private isPrimaryStart(token: Token | undefined): boolean {
    return token?.type === 'term' || token?.type === 'not' || token?.type === 'lparen';
  }
}

function compileBoardSearch(query: string): Evaluator {
  const trimmed = query.trim();
  if (!trimmed) return () => true;
  try {
    return new BoardSearchParser(tokenize(trimmed)).parse();
  } catch {
    const fallback = trimmed.toLowerCase();
    return (board) => boardText(board).toLowerCase().includes(fallback);
  }
}

export function filterBoards(boards: BoardEntry[], query: string): BoardEntry[] {
  const match = compileBoardSearch(query);
  return boards.filter(match);
}
