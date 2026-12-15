const PantryItem = require('../models/PantryItem');
const aiService = require('./aiService');
const { Op } = require('sequelize');

// ═══════════════════════════════════════════
//  MEAL SUGGESTIONS
// ═══════════════════════════════════════════

const VALID_MEAL_CATEGORIES = new Set(['BREAKFAST', 'LUNCH', 'DINNER', 'SNACK', 'ALL']);

async function generateSuggestions(filters = {}) {
  console.log('🍽️ Generating meal suggestions with filters:', filters);

  // 1. Get current pantry items
  const allItems = await PantryItem.findAll();
  if (allItems.length === 0) {
    return [];
  }

  // 2. Apply dietary filter
  let filteredItems = [...allItems];
  if (filters.dietaryType && filters.dietaryType !== 'ALL') {
    filteredItems = filteredItems.filter(
      (item) => item.dietary_type === filters.dietaryType
    );
  }

  // 3. Apply urgency filter
  const today = new Date();
  const threeDaysLater = new Date();
  threeDaysLater.setDate(today.getDate() + 3);

  if (filters.urgency === 'USE_SOON') {
    filteredItems = filteredItems.filter((item) => {
      if (!item.estimated_expiry) return false;
      const expiry = new Date(item.estimated_expiry);
      return expiry <= threeDaysLater;
    });
  } else if (filters.urgency === 'STABLE') {
    filteredItems = filteredItems.filter((item) => {
      if (!item.estimated_expiry) return true;
      const expiry = new Date(item.estimated_expiry);
      return expiry > threeDaysLater;
    });
  }

  if (filteredItems.length === 0) {
    return [];
  }

  // 4. Build ingredient list for AI prompt
  const ingredientList = filteredItems
    .map(
      (item) =>
        `- ${item.name}: ${item.quantity} ${item.unit} (expires: ${item.estimated_expiry || 'N/A'}, type: ${item.dietary_type})`
    )
    .join('\n');

  // 5. Validate mealCategory against allowlist before interpolation
  const safeCategory =
    filters.mealCategory && VALID_MEAL_CATEGORIES.has(filters.mealCategory)
      ? filters.mealCategory
      : 'ALL';

  const categoryClause =
    safeCategory !== 'ALL'
      ? `Only suggest meals in the category: ${safeCategory}`
      : 'Include a mix of BREAKFAST, LUNCH, DINNER, and SNACK categories.';

  // 6. Build AI prompt — instructions in system, data in user
  const systemPrompt = `You are a professional chef and meal planning assistant. \
Suggest 6 to 8 meals using primarily the pantry ingredients provided. \
Prioritize ingredients expiring soonest to minimize food waste. \
For each meal return a JSON object with: id, name, description, mealCategory \
(BREAKFAST/LUNCH/DINNER/SNACK), dietaryType (VEG/NON_VEG/VEGAN), cookingTime (integer minutes), \
servings (integer), difficulty (Easy/Medium/Hard), matchScore (0-100 integer), \
availableIngredients (string array), missingIngredients (string array — keep minimal). \
Prioritize high matchScore meals. Keep missingIngredients to common staples or empty. \
Return ONLY a valid JSON array. No extra text.`;

  const userContent = `Available pantry ingredients:\n${ingredientList}\n\n${categoryClause}`;

  return await aiService.askAIForJson(systemPrompt, userContent);
}

// ═══════════════════════════════════════════
//  15-MINUTE ACTION PLAN (RECIPE)
// ═══════════════════════════════════════════

async function generateActionPlan(request) {
  console.log('👨‍🍳 Generating action plan for:', request.mealName || 'Quick recipe');

  // 1. Get current pantry
  const pantryItems = await PantryItem.findAll();

  const ingredientList = pantryItems
    .map((item) => `- ${item.name}: ${item.quantity} ${item.unit}`)
    .join('\n');

  // 2. Build the meal clause — sanitize mealName before interpolation
  let mealClause;

  if (request.quickMode) {
    const expiringInfo = pantryItems
      .filter((item) => item.estimated_expiry)
      .sort((a, b) => new Date(a.estimated_expiry) - new Date(b.estimated_expiry))
      .map((item) => `- ${item.name} (expires: ${item.estimated_expiry})`)
      .join('\n');

    mealClause = `Choose the BEST meal that uses the ingredients expiring soonest:\n${expiringInfo || 'No expiry dates available. Choose any good combination.'}`;
  } else if (request.mealName && request.mealName.trim()) {
    // Strip everything except word chars, spaces, hyphens, and commas; cap at 100 chars
    const safeMealName = request.mealName
      .replace(/[^\w\s\-,]/g, '')
      .slice(0, 100)
      .trim();
    mealClause = `Create a recipe for: ${safeMealName}`;
  } else {
    mealClause = 'Choose the best quick meal possible with the available ingredients.';
  }

  // 3. Build AI prompt — instructions in system, data in user
  const systemPrompt = `You are a professional chef. Create a detailed 15-MINUTE cooking action plan. \
STRICT RULES: use only the provided pantry ingredients plus basic staples (salt, pepper, oil, water); \
total cooking time must be approximately 15 minutes; steps must be practical and time-boxed. \
Return a JSON object with this EXACT structure: \
{"name":"...","description":"...","mealCategory":"BREAKFAST|LUNCH|DINNER|SNACK", \
"dietaryType":"VEG|NON_VEG|VEGAN","cookingTime":15,"servings":2,"difficulty":"Easy|Medium|Hard", \
"ingredients":[{"name":"...","quantity":"...","available":true}], \
"steps":[{"stepNumber":1,"title":"...","instruction":"...","timeMinutes":3}]} \
Each step must have timeMinutes; all step times should roughly sum to 15. \
Mark available:true if in pantry, false for assumed staples. Return ONLY valid JSON. No extra text.`;

  const userContent = `Available pantry ingredients:\n${ingredientList}\n\n${mealClause}`;

  return await aiService.askAIForJson(systemPrompt, userContent);
}

// ═══════════════════════════════════════════
//  WEEKLY MEAL SUMMARY
// ═══════════════════════════════════════════

async function generateWeeklySummary() {
  console.log('📅 Generating weekly meal summary...');

  // 1. Get all pantry items
  const allItems = await PantryItem.findAll();

  if (allItems.length === 0) {
    return {
      totalMeals: 0,
      totalIngredients: 0,
      expiringCount: 0,
      shoppingListCount: 0,
      dailyPlan: {},
      shoppingList: [],
      usePriority: [],
    };
  }

  // 2. Calculate stats
  const today = new Date();
  const fiveDaysLater = new Date();
  fiveDaysLater.setDate(today.getDate() + 5);

  const expiringItems = allItems
    .filter((item) => {
      if (!item.estimated_expiry) return false;
      const expiry = new Date(item.estimated_expiry);
      return expiry >= today && expiry <= fiveDaysLater;
    })
    .sort((a, b) => new Date(a.estimated_expiry) - new Date(b.estimated_expiry));

  const usePriorityNames = expiringItems.map(
    (item) => `${item.name} (expires: ${item.estimated_expiry})`
  );

  // 3. Build ingredient list for AI
  const ingredientList = allItems
    .map(
      (item) =>
        `- ${item.name}: ${item.quantity} ${item.unit} (expires: ${item.estimated_expiry || 'N/A'}, category: ${item.category}, diet: ${item.dietary_type})`
    )
    .join('\n');

  // 4. AI prompt for weekly plan — instructions in system, data in user
  const systemPrompt = `You are a professional meal planner. Create a realistic weekly meal plan for 7 days \
(Monday through Sunday) based on the pantry inventory provided. RULES: use expiring ingredients first in \
early-week meals; meals should be practical, quick (15-30 min); the shopping list contains items needed \
but NOT in pantry; usePriority lists items that MUST be used within 3-5 days. \
Return a JSON object with this EXACT structure: \
{"totalMeals":<int>,"totalIngredients":${allItems.length},"expiringCount":${expiringItems.length}, \
"shoppingListCount":<int>,"dailyPlan":{"Monday":{"breakfast":"...","lunch":"...","dinner":"..."}, \
"Tuesday":{"breakfast":"...","lunch":"...","dinner":"..."},"Wednesday":{"breakfast":"...","lunch":"...","dinner":"..."}, \
"Thursday":{"breakfast":"...","lunch":"...","dinner":"..."},"Friday":{"breakfast":"...","lunch":"...","dinner":"..."}, \
"Saturday":{"breakfast":"...","lunch":"...","dinner":"..."},"Sunday":{"breakfast":"...","lunch":"...","dinner":"..."}}, \
"shoppingList":["item1"],"usePriority":["item1 (reason)"]} \
Return ONLY valid JSON. No extra text.`;

  const userContent = `Current pantry inventory:\n${ingredientList}\n\nItems expiring soonest (USE THESE FIRST):\n${usePriorityNames.length > 0 ? usePriorityNames.join('\n') : 'None'}`;

  return await aiService.askAIForJson(systemPrompt, userContent);
}

module.exports = {
  generateSuggestions,
  generateActionPlan,
  generateWeeklySummary,
};