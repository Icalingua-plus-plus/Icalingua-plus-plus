import ChatGroup from '@icalingua/types/ChatGroup'
import DatabaseUpgradeProgress from '@icalingua/types/DatabaseUpgradeProgress'
import IgnoreChatInfo from '@icalingua/types/IgnoreChatInfo'
import Message from '@icalingua/types/Message'
import MessagePageOptions, { MessagePagination, MessageSearchPagination } from '@icalingua/types/MessagePage'
import Room from '@icalingua/types/Room'
import StorageProvider from '@icalingua/types/StorageProvider'
import DBWorkerClient from './DBWorkerClient'
import { DBWorkerTargetKind, deserializeDBWorkerError, SerializedDBWorkerError } from './DBWorkerProtocol'
import { SQLiteMessageSearchTimesOptions } from './SQLiteMessageSearchIndex'
import {
    sqliteMessageSearchSourceMethod,
    type SQLiteMessageSearchSourceRequest,
    type SQLiteMessageSearchSourceResult,
} from './SQLiteMessageSearchSource'

interface SQLiteOpt {
    dataPath: string
    searchDataPath?: string
}

export interface DBWorkerClientLike {
    readonly isClosed: boolean
    createTarget(
        kind: DBWorkerTargetKind,
        args: unknown[],
        callbacks?: Record<string, (...args: any[]) => any>,
        eventHandler?: (name: string, payload: unknown) => void,
    ): Promise<string>
    callTarget<T>(targetId: string, method: string, args?: unknown[]): Promise<T>
    disposeTarget(targetId: string): Promise<void>
    terminate(): Promise<void>
}

export type DBWorkerClientFactory = (name: string) => DBWorkerClientLike

interface ReadRequest {
    method: string
    args: unknown[]
    resolve: (value: any) => void
    reject: (error: unknown) => void
}

type WorkerTargetResult = { targetId: string } | { error: unknown }

interface DedicatedWorkerTarget {
    client: DBWorkerClientLike
    targetPromise: Promise<WorkerTargetResult>
}

interface ReadWorkerLane {
    index: number
    client: DBWorkerClientLike
    targetPromise: Promise<string | null>
    busy: boolean
    healthy: boolean
}

const sqliteReadWorkerCount = 2
const createDBWorkerClient: DBWorkerClientFactory = (name) => new DBWorkerClient(name)

export default class SQLStorageProviderWorker implements StorageProvider {
    id: string
    type: 'sqlite3'
    errorHandle: Function
    onUpgradeProgress?: (progress: DatabaseUpgradeProgress) => void
    private readonly connectOpt: SQLiteOpt
    private readonly workerFactory: DBWorkerClientFactory
    private readonly searchSource: DedicatedWorkerTarget
    private readonly writer: DedicatedWorkerTarget
    private readonly readLanes: ReadWorkerLane[]
    private readonly readQueue: ReadRequest[] = []
    private writeTail: Promise<void> = Promise.resolve()
    private searchIndexReady = false
    private closed = false

    constructor(
        id: string,
        type: 'sqlite3',
        connectOpt: SQLiteOpt,
        errorHandle: Function = console.error,
        workerFactory: DBWorkerClientFactory = createDBWorkerClient,
    ) {
        this.id = id
        this.type = type
        this.connectOpt = connectOpt
        this.errorHandle = errorHandle
        this.workerFactory = workerFactory
        this.searchSource = this.createDedicatedTarget(`icalingua-db-fts-source-${id}`, 'sqlReader')
        this.writer = this.createDedicatedTarget(
            `icalingua-db-write-${id}`,
            'sql',
            {
                [sqliteMessageSearchSourceMethod]: (request: SQLiteMessageSearchSourceRequest) =>
                    this.callDedicatedTarget<SQLiteMessageSearchSourceResult>(
                        this.searchSource,
                        sqliteMessageSearchSourceMethod,
                        [request],
                    ),
            },
            (name, payload) => this.handleEvent(name, payload),
        )
        this.readLanes = Array.from({ length: sqliteReadWorkerCount }, (_, index) => this.createReadLane(index))
    }

    isMessageSearchIndexReady(): boolean {
        return this.searchIndexReady
    }

    async validateMessageSearchIndex(): Promise<void> {
        await this.callWriter<void>('validateMessageSearchIndex')
    }

    async migrateLegacyAtMessages(): Promise<void> {
        if (this.closed || !this.searchIndexReady) return
        // Keep the migration on the single primary writer. The migration core yields
        // between timestamp batches, so later calls can be dispatched to this same
        // Worker without making a second SQLite connection or extending writeTail.
        await this.writeTail
        if (this.closed) return
        await this.callWriter<void>('migrateLegacyAtMessages')
    }

    async connect(): Promise<void> {
        await this.enqueueWrite<void>('connect')
    }

    async addRoom(room: Room): Promise<any> {
        return this.enqueueWrite('addRoom', [room])
    }

    async updateRoom(roomId: number, room: Partial<Room>): Promise<any> {
        return this.enqueueWrite('updateRoom', [roomId, room])
    }

    async syncBridgeSnapshot(snapshot: { rooms?: Room[]; chatGroups?: ChatGroup[] }): Promise<void> {
        await this.enqueueWrite<void>('syncBridgeSnapshot', [snapshot])
    }

    async removeRoom(roomId: number): Promise<any> {
        return this.enqueueWrite('removeRoom', [roomId])
    }

    async getAllRooms(): Promise<Room[]> {
        return (await this.enqueueRead<Room[]>('getAllRooms')) || []
    }

    async getRoom(roomId: number): Promise<Room> {
        return (await this.enqueueRead<Room>('getRoom', [roomId])) || null
    }

    async addChatGroup(chatGroup: ChatGroup): Promise<any> {
        return this.enqueueWrite('addChatGroup', [chatGroup])
    }

    async updateChatGroup(name: string, chatGroup: Partial<ChatGroup>): Promise<any> {
        return this.enqueueWrite('updateChatGroup', [name, chatGroup])
    }

    async removeChatGroup(name: string): Promise<any> {
        return this.enqueueWrite('removeChatGroup', [name])
    }

    async getAllChatGroups(): Promise<ChatGroup[]> {
        return (await this.enqueueRead<ChatGroup[]>('getAllChatGroups')) || []
    }

    async getUnreadCount(priority: number): Promise<number> {
        return (await this.enqueueRead<number>('getUnreadCount', [priority])) || 0
    }

    async getFirstUnreadRoom(priority: number): Promise<Room> {
        return (await this.enqueueRead<Room>('getFirstUnreadRoom', [priority])) || null
    }

    async getIgnoredChats(): Promise<IgnoreChatInfo[]> {
        return (await this.enqueueRead<IgnoreChatInfo[]>('getIgnoredChats')) || []
    }

    async isChatIgnored(id: number): Promise<boolean> {
        return (await this.enqueueRead<boolean>('isChatIgnored', [id])) || false
    }

    async addIgnoredChat(info: IgnoreChatInfo): Promise<any> {
        return this.enqueueWrite('addIgnoredChat', [info])
    }

    async removeIgnoredChat(roomId: number): Promise<any> {
        return this.enqueueWrite('removeIgnoredChat', [roomId])
    }

    async addMessage(roomId: number, message: Message): Promise<any> {
        return this.enqueueWrite('addMessage', [roomId, message])
    }

    async updateMessage(roomId: number, messageId: string | number, message: Partial<Message>): Promise<any> {
        return this.enqueueWrite('updateMessage', [roomId, messageId, message])
    }

    async replaceMessage(roomId: number, messageId: string | number, message: Message): Promise<any> {
        return this.enqueueWrite('replaceMessage', [roomId, messageId, message])
    }

    async removeMessages(roomId: number, messageIds: (string | number)[]): Promise<string[]> {
        return (await this.enqueueWrite<string[]>('removeMessages', [roomId, messageIds])) || []
    }

    async fetchMessages(roomId: number, options: MessagePageOptions, limit: number): Promise<Message[]> {
        return (await this.enqueueRead<Message[]>('fetchMessages', [roomId, options, limit])) || []
    }

    async fetchMessagesBySender(
        roomId: number,
        senderId: string,
        pagination: MessagePagination,
        limit: number,
        snapshotTime?: number,
    ): Promise<Message[]> {
        return (
            (await this.enqueueRead<Message[]>('fetchMessagesBySender', [
                roomId,
                senderId,
                pagination,
                limit,
                snapshotTime,
            ])) || []
        )
    }

    async searchMessages(
        roomId: number,
        keyword: string,
        pagination: MessageSearchPagination,
        limit: number,
        senderId?: string,
        startTime?: number,
        endTime?: number,
    ): Promise<Message[]> {
        return (
            (await this.enqueueRead<Message[]>('searchMessages', [
                roomId,
                keyword,
                pagination,
                limit,
                senderId,
                startTime,
                endTime,
            ])) || []
        )
    }

    async fetchImageMessages(
        roomId: number,
        pagination: MessagePagination,
        limit: number,
        endTime?: number,
    ): Promise<Message[]> {
        return (await this.enqueueRead<Message[]>('fetchImageMessages', [roomId, pagination, limit, endTime])) || []
    }

    async getMessage(roomId: number, messageId: string): Promise<Message> {
        return (await this.enqueueRead<Message>('getMessage', [roomId, messageId])) || null
    }

    async fetchMessagesAround(roomId: number, messageId: string, before: number, after: number): Promise<Message[]> {
        return (await this.enqueueRead<Message[]>('fetchMessagesAround', [roomId, messageId, before, after])) || []
    }

    async countUnreadMessagesFrom(roomId: number, messageId: string | number): Promise<number> {
        return (await this.enqueueRead<number>('countUnreadMessagesFrom', [roomId, messageId])) || 0
    }

    async resolveUnreadTargetMessageId(roomId: number, unreadCount: number): Promise<string | null> {
        return (await this.enqueueRead<string | null>('resolveUnreadTargetMessageId', [roomId, unreadCount])) || null
    }

    async addMessages(roomId: number, messages: Message[]): Promise<any> {
        return this.enqueueWrite('addMessages', [roomId, messages])
    }

    async close(): Promise<void> {
        if (this.closed) return
        this.closed = true
        this.searchIndexReady = false
        while (this.readQueue.length) this.readQueue.shift()?.resolve(undefined)

        const readTerminations = this.readLanes.map((lane) =>
            lane.client.terminate().catch((error) => this.reportBackgroundError(error)),
        )
        await this.writeTail
        await this.disposeDedicatedTarget(this.writer)
        await this.disposeDedicatedTarget(this.searchSource)
        await Promise.allSettled(readTerminations)
    }

    private createDedicatedTarget(
        name: string,
        kind: DBWorkerTargetKind,
        callbacks: Record<string, (...args: any[]) => any> = {},
        eventHandler?: (name: string, payload: unknown) => void,
    ): DedicatedWorkerTarget {
        const client = this.workerFactory(name)
        const targetPromise = client
            .createTarget(kind, [this.id, this.type, this.connectOpt], callbacks, eventHandler)
            .then((targetId) => ({ targetId }))
            .catch((error) => ({ error }))
        return { client, targetPromise }
    }

    private async disposeDedicatedTarget(worker: DedicatedWorkerTarget): Promise<void> {
        const target = await worker.targetPromise
        try {
            if ('targetId' in target) await worker.client.disposeTarget(target.targetId)
        } catch (error) {
            this.reportBackgroundError(error)
        } finally {
            await worker.client.terminate().catch((error) => this.reportBackgroundError(error))
        }
    }

    private createReadLane(index: number): ReadWorkerLane {
        const lane = {
            index,
            client: this.workerFactory(`icalingua-db-read-${index + 1}-${this.id}`),
            targetPromise: Promise.resolve(null),
            busy: false,
            healthy: true,
        } as ReadWorkerLane
        lane.targetPromise = this.createReadTarget(lane)
        return lane
    }

    private createReadTarget(lane: ReadWorkerLane): Promise<string | null> {
        return lane.client
            .createTarget('sqlReader', [this.id, this.type, this.connectOpt], {
                searchTimes: (keyword: string, options: SQLiteMessageSearchTimesOptions) =>
                    this.searchMessageTimes(keyword, options),
            })
            .catch((error) => {
                lane.healthy = false
                this.reportBackgroundError(error)
                return null
            })
    }

    private restartReadLane(lane: ReadWorkerLane): void {
        if (this.closed) return
        const previousClient = lane.client
        lane.client = this.workerFactory(`icalingua-db-read-${lane.index + 1}-${this.id}`)
        lane.healthy = true
        lane.targetPromise = this.createReadTarget(lane)
        void previousClient.terminate().catch((error) => this.reportBackgroundError(error))
    }

    private enqueueWrite<T>(method: string, args: unknown[] = []): Promise<T | undefined> {
        if (this.closed) return Promise.resolve(undefined)
        const operation = this.writeTail.then(() => this.callWriter<T>(method, args))
        this.writeTail = operation.then(
            () => undefined,
            () => undefined,
        )
        return operation
    }

    private async enqueueRead<T>(method: string, args: unknown[] = []): Promise<T | undefined> {
        if (this.closed) return undefined
        const precedingWrites = this.writeTail
        await precedingWrites
        if (this.closed) return undefined
        return new Promise<T | undefined>((resolve, reject) => {
            this.readQueue.push({ method, args, resolve, reject })
            this.dispatchReads()
        })
    }

    private dispatchReads(): void {
        if (this.closed) return
        while (this.readQueue.length) {
            const lane = this.readLanes.find((candidate) => candidate.healthy && !candidate.busy)
            if (!lane) {
                if (this.readLanes.some((candidate) => candidate.healthy)) return
                const request = this.readQueue.shift()
                if (request) void this.callWriter(request.method, request.args).then(request.resolve, request.reject)
                continue
            }
            const request = this.readQueue.shift()
            if (!request) return
            lane.busy = true
            void this.runRead(lane, request)
        }
    }

    private async runRead(lane: ReadWorkerLane, request: ReadRequest): Promise<void> {
        try {
            const targetId = await lane.targetPromise
            const result = targetId
                ? await lane.client.callTarget(targetId, request.method, request.args)
                : await this.callWriter(request.method, request.args)
            request.resolve(result)
        } catch (error) {
            if (this.closed) request.resolve(undefined)
            else request.reject(this.reportForegroundError(error))
        } finally {
            const shouldRestart = lane.client.isClosed && !this.closed
            lane.busy = false
            if (shouldRestart) this.restartReadLane(lane)
            this.dispatchReads()
        }
    }

    private async callWriter<T>(method: string, args: unknown[] = []): Promise<T | undefined> {
        try {
            return await this.callDedicatedTarget<T>(this.writer, method, args)
        } catch (error) {
            if (this.closed) return undefined
            throw this.reportForegroundError(error)
        }
    }

    private async callDedicatedTarget<T>(
        worker: DedicatedWorkerTarget,
        method: string,
        args: unknown[] = [],
    ): Promise<T> {
        const target = await worker.targetPromise
        if ('error' in target) throw target.error
        return worker.client.callTarget<T>(target.targetId, method, args)
    }

    private async searchMessageTimes(
        keyword: string,
        options: SQLiteMessageSearchTimesOptions,
    ): Promise<number[] | null> {
        return (await this.callWriter<number[] | null>('searchMessageTimes', [keyword, options])) ?? null
    }

    private handleEvent(name: string, payload: unknown): void {
        if (name === 'upgradeProgress') {
            try {
                this.onUpgradeProgress?.(payload as DatabaseUpgradeProgress)
            } catch (error) {
                this.reportBackgroundError(error)
            }
            return
        }
        if (name === 'messageSearchStatus') {
            this.searchIndexReady = Boolean((payload as any)?.ready)
            return
        }
        if (name === 'error') this.reportBackgroundError(deserializeDBWorkerError(payload as SerializedDBWorkerError))
    }

    private reportForegroundError(error: unknown): unknown {
        try {
            this.errorHandle(error)
        } catch (reportedError) {
            return reportedError
        }
        return error
    }

    private reportBackgroundError(error: unknown): void {
        try {
            this.errorHandle(error)
        } catch {
            // Background events and shutdown cleanup must not break database queues.
        }
    }
}
