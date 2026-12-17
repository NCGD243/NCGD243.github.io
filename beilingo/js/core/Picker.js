import { shuffle } from "../utils/shuffle.js";

export class Picker {
  constructor(exercises) {
    this.exercises = exercises;
  }

  pick(lessonIndex) {
    const eligible = this.exercises.filter(exercise =>
      exercise.lessonIndex === lessonIndex);
    if (eligible.length === 0) {
      throw new RangeError(`No exercises found for lesson ${lessonIndex + 1}`);
    }
    return eligible[0].shuffle ? shuffle(eligible) : eligible;
  }
}
