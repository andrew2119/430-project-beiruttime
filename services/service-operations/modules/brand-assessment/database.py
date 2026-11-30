"""Connection-bound preparation repository; the caller owns the transaction."""
import re


class Rows:
    def __init__(self, rows):
        self.rows = rows

    def fetchone(self):
        return self.rows[0] if self.rows else None


class Database:
    def __init__(self, tx):
        self.tx = tx

    async def execute(self, query, values=()):
        if query in ('BEGIN IMMEDIATE', 'COMMIT', 'ROLLBACK'):
            return Rows([])
        if query.startswith('INSERT OR REPLACE INTO l17_records VALUES'):
            query = 'INSERT INTO l17_records VALUES(?,?) ON CONFLICT(subject) DO UPDATE SET body=excluded.body'
        index = iter(range(1, len(values)+1))
        query = re.sub(r'\?', lambda match: '$' + str(next(index)), query)
        if query.lstrip().startswith('SELECT'):
            return Rows(await self.tx.fetch(query, *values))
        await self.tx.execute(query, *values)
        return Rows([])
