import creative from "../../../addons/creative-studio/artifact.json";
import materials from "../../../addons/creative-studio/panels/materials.json";
import pet from "../../../addons/desktop-pet/artifact.json";
import petView from "../../../addons/desktop-pet/panels/pet.json";
import weather from "../../../addons/weather-panel/artifact.json";
import weatherView from "../../../addons/weather-panel/panels/weather.json";
import { reviewedAddon } from "../artifacts/reviewed";
export const isPet = reviewedAddon(pet, { "panels/pet.json": petView });
export const isWeather = reviewedAddon(weather, { "panels/weather.json": weatherView });

export const isCreative = reviewedAddon(creative, { "panels/materials.json": materials });
