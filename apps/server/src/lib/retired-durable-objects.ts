import { DurableObject } from 'cloudflare:workers';

/**
 * The old MCP server's Durable Object classes, now empty: nothing binds or calls them.
 * shortcut: kept because removing a class needs a `deleted_classes` migration, which erases
 * its stored data on deploy; delete both with that migration once nothing needs the old
 * MCP sessions.
 */
export class ZeroMCP extends DurableObject {}
export class ThinkingMCP extends DurableObject {}
