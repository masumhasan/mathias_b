import type { Types } from 'mongoose';
import { createError } from '../../middleware/errorHandler';
import { Quiz, QuizAttempt, IQuiz } from '../models/Quiz';
import { Lesson } from '../models/Lesson';
import { canAccessCourse } from './accessService';
import { recordProgress } from './lessonService';

export interface Grade {
  scorePct: number;
  passed: boolean;
}

/** Pure grading: one answer index per question, whole-question scoring. */
export function gradeQuiz(quiz: Pick<IQuiz, 'questions' | 'passMarkPct'>, answers: number[]): Grade {
  const { questions } = quiz;
  if (!questions.length) throw createError('This quiz has no questions yet.', 422);
  if (answers.length !== questions.length) {
    throw createError(`Expected ${questions.length} answers, received ${answers.length}.`, 400);
  }
  if (answers.some((a, i) => !Number.isInteger(a) || a < 0 || a >= questions[i].options.length)) {
    throw createError('An answer points at an option that does not exist.', 400);
  }

  const correct = questions.filter((q, i) => q.correctIndex === answers[i]).length;
  const scorePct = Math.round((correct / questions.length) * 100);
  return { scorePct, passed: scorePct >= quiz.passMarkPct };
}

/**
 * Grades on the server and stores the attempt. The response carries the score, pass/fail and,
 * like the course's module checks, the right answer with its explanation for every question.
 * shortcut: that makes retakes answer-aware (a formative check, not an exam); the lesson payload
 * itself still never carries the key. Move `review` behind a pass if the checks ever gate something paid.
 */
export async function submitAttempt(userId: string, quizId: Types.ObjectId, answers: number[]) {
  const quiz = await Quiz.findById(quizId);
  if (!quiz) throw createError('Quiz not found.', 404);
  if (!(await canAccessCourse(userId, quiz.courseId))) throw createError('Enrol in this course to take the quiz.', 403);

  const grade = gradeQuiz(quiz, answers);
  const attempt = await QuizAttempt.create({ userId, quizId, answers, ...grade });

  if (grade.passed) {
    const lesson = await Lesson.findById(quiz.lessonId);
    if (lesson) await recordProgress(userId, lesson, { completed: true });
  }
  const review = quiz.questions.map((q) => ({ correctIndex: q.correctIndex, why: q.why ?? null }));
  return { attemptId: attempt._id, ...grade, passMarkPct: quiz.passMarkPct, review };
}
