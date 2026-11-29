import { Knex } from 'knex'
import { DBVersion } from '@icalingua/types/SQLTableTypes'

const upg26to27 = async (db: Knex) => {
    if (!(await db.schema.hasColumn('rooms', 'notifyMode'))) {
        await db.schema.alterTable('rooms', (table) => {
            table.integer('notifyMode').nullable()
        })
    }
    await db<DBVersion>('dbVersion').update({ dbVersion: 27 })
}

export default upg26to27
