import { randomUUID } from 'node:crypto';
import { fields, InputError, isRecordId, isTimestamp, requireValid } from './validation.js';

const uncategorized = '未分類';
const emptyWarehouse = () => ({ categories: [], reviews: [] });

function validateName(name, maximum, label) {
  requireValid(typeof name === 'string' && name.length > 0 && name.length <= maximum && name.trim() === name,
    label + '須為 1 至 ' + maximum + ' 字元。');
}

function validateReview(review, categoryIds, allowUncategorized = false) {
  validateName(review.name, 120, '評價名稱');
  requireValid(categoryIds.has(review.categoryId) || (allowUncategorized && review.categoryId === null),
    '請選擇仍存在的分類。');
  requireValid(Number.isFinite(review.rating) && review.rating >= 0.5 && review.rating <= 5
    && Number.isInteger(review.rating * 2), '請選擇 0.5 至 5 星，每次以 0.5 星為單位。');
  requireValid(typeof review.notes === 'string' && review.notes.length <= 2000, '文字評價最多 2,000 字元。');
}

export function validateWarehouse(warehouse) {
  fields(warehouse, ['categories', 'reviews']);
  requireValid(Array.isArray(warehouse.categories) && Array.isArray(warehouse.reviews), '倉庫紀錄必須為陣列。');
  const categoryIds = new Set();
  const names = new Set([uncategorized]);
  for (const category of warehouse.categories) {
    fields(category, ['id', 'name']);
    validateName(category.name, 40, '分類名稱');
    requireValid(isRecordId(category.id) && !categoryIds.has(category.id), '倉庫分類識別碼無效或重複。');
    requireValid(!names.has(category.name), '分類名稱已存在或為系統保留。');
    categoryIds.add(category.id);
    names.add(category.name);
  }
  const reviewIds = new Set();
  for (const review of warehouse.reviews) {
    fields(review, ['id', 'name', 'categoryId', 'rating', 'notes', 'createdAt']);
    validateReview(review, categoryIds, true);
    requireValid(isRecordId(review.id) && !reviewIds.has(review.id), '倉庫評價識別碼無效或重複。');
    requireValid(isTimestamp(review.createdAt), '倉庫評價的新增時間不符。');
    reviewIds.add(review.id);
  }
}

const trimmed = value => typeof value === 'string' ? value.trim() : value;

export function createWarehouse(storage) {
  return {
    view: async () => (await storage.read()).warehouse ?? emptyWarehouse(),
    change: input => storage.transact((data, now) => {
      const warehouse = data.warehouse ??= emptyWarehouse();
      let category;
      let review;
      switch (input?.action) {
        case 'category.create': {
          fields(input, ['action', 'name']);
          const name = trimmed(input.name);
          validateName(name, 40, '分類名稱');
          requireValid(name !== uncategorized, '「未分類」為系統保留名稱。');
          requireValid(!warehouse.categories.some(entry => entry.name === name), '分類名稱已存在。');
          category = { id: randomUUID(), name };
          warehouse.categories.push(category);
          break;
        }
        case 'category.delete': {
          fields(input, ['action', 'id', 'expectedCount']);
          requireValid(isRecordId(input.id), '請選擇可刪除的分類。');
          requireValid(Number.isInteger(input.expectedCount) && input.expectedCount >= 0, '受影響筆數無效。');
          category = warehouse.categories.find(entry => entry.id === input.id);
          if (!category) throw new InputError('分類已不存在。請重新確認分類清單。', 409);
          const affected = warehouse.reviews.filter(entry => entry.categoryId === input.id);
          if (affected.length !== input.expectedCount) {
            throw new InputError('此分類的評價筆數已變更。請重新確認筆數後再刪除。', 409);
          }
          warehouse.categories = warehouse.categories.filter(entry => entry.id !== input.id);
          for (const entry of affected) entry.categoryId = null;
          break;
        }
        case 'review.delete': {
          fields(input, ['action', 'id']);
          requireValid(isRecordId(input.id), '請選擇要刪除的評價。');
          const index = warehouse.reviews.findIndex(entry => entry.id === input.id);
          if (index < 0) throw new InputError('評價已不存在。請重新確認評價清單。', 409);
          warehouse.reviews.splice(index, 1);
          break;
        }
        case 'review.create':
        case 'review.update': {
          const editing = input.action === 'review.update';
          const required = ['action', 'name', 'categoryId', 'rating'];
          if (editing) required.push('id');
          fields(input, required, ['notes']);
          let existing;
          if (editing) {
            requireValid(isRecordId(input.id), '請選擇要編輯的評價。');
            existing = warehouse.reviews.find(entry => entry.id === input.id);
            if (!existing) throw new InputError('評價已不存在。請重新確認評價清單。', 409);
          }
          const keepUncategorized = existing?.categoryId === null && input.categoryId === null;
          requireValid(keepUncategorized || isRecordId(input.categoryId), '請選擇分類。');
          const categoryIds = new Set(warehouse.categories.map(entry => entry.id));
          if (!keepUncategorized && !categoryIds.has(input.categoryId)) {
            throw new InputError('分類已不存在。請重新選擇分類。', 409);
          }
          review = {
            id: existing?.id ?? randomUUID(), name: trimmed(input.name), categoryId: input.categoryId,
            rating: input.rating, notes: Object.hasOwn(input, 'notes') ? input.notes : '',
            createdAt: existing?.createdAt ?? now.toISOString()
          };
          validateReview(review, categoryIds, keepUncategorized);
          if (existing) Object.assign(existing, review);
          else warehouse.reviews.push(review);
          break;
        }
        default:
          throw new InputError('找不到此倉庫操作。');
      }
      return { warehouse, category, review };
    })
  };
}
