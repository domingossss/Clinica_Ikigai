import type { Pool } from 'mysql2/promise';
import poolPadrao from '../config/database.js';
import { mockStore } from '../utils/mock-store.js';
import { InMemoryWhatsAppClinicRepository } from './whatsapp/inMemoryRepository.js';
import { MySqlWhatsAppClinicRepository } from './whatsapp/mysqlRepository.js';
import type { WhatsAppClinicRepository } from './whatsapp/types.js';

export * from './whatsapp/types.js';
export * from './whatsapp/helpers.js';
export { InMemoryWhatsAppClinicRepository } from './whatsapp/inMemoryRepository.js';
export { MySqlWhatsAppClinicRepository } from './whatsapp/mysqlRepository.js';

export function createWhatsAppClinicRepository(
  mode: 'memory' | 'mysql' = 'memory',
  dbPool: Pool = poolPadrao
): WhatsAppClinicRepository {
  if (mode === 'mysql') {
    return new MySqlWhatsAppClinicRepository(dbPool);
  }
  return new InMemoryWhatsAppClinicRepository(mockStore);
}
