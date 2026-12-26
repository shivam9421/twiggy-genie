const fs = require('node:fs');
const path = require('node:path');

const datasetDirectory = path.resolve(__dirname, '../../DATASET');

function readJsonFile(filename) {
  const filePath = path.join(datasetDirectory, filename);
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

const restaurants = readJsonFile('restaurants.json');
const dishes = readJsonFile('dishes.json');

const restaurantsById = new Map(restaurants.map((restaurant) => [restaurant.id, restaurant]));
const dishesById = new Map(dishes.map((dish) => [dish.id, dish]));

module.exports = { restaurants, dishes, restaurantsById, dishesById };
