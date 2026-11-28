/*
 * Боти-учасники для навантаження кімнати (#32 п. 6). Каркас: розбирає аргументи й друкує план.
 * Підключення до LiveKit (data-канал позицій, тестовий звук) — разом з епіками «Кімната» і «Звук».
 * Запуск: npx tsx tools/bots/cli.ts --room <посилання> --count 30 --duration 120
 */
import { parseArgs } from './args.ts'

try {
  const options = parseArgs(process.argv.slice(2))
  console.info(
    `План: ${options.count} ботів у ${options.room} на ${options.durationSeconds} с, дії: ${options.behaviours.join(', ')}.`,
  )
  console.error('Ще не реалізовано: з\'явиться з епіком «Кімната» (tools/bots/README.md).')
  process.exit(1)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(2)
}
