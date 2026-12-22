'use strict';

const GUIDE_PAGES = [
  {
    id: 'start',
    title: 'Как начать пользоваться',
    blocks: [
      {
        type: 'p',
        text: 'Скачайте актуальный релиз: в README на первой странице есть кнопка DOWNLOAD — она ведёт на вкладку последнего релиза GitHub Releases. Выберите файл для своей ОС: portable или установщик для Windows, AppImage для Linux, dmg для macOS.',
      },
      {
        type: 'p',
        text: 'Запустите приложение. Конфигурация и пользовательские копии промтов и шаблонов хранятся вне репозитория: в %APPDATA%\\sdlc-deck (Windows), ~/.config/sdlc-deck (Linux) или ~/Library/Application Support/sdlc-deck (macOS). Путь конфигурации можно переопределить переменной окружения SDLC_DECK_CONFIG.',
      },
      {
        type: 'p',
        text: 'Добавьте проект: в шапке откройте список «Проект» → «＋ Добавить проект…» или зайдите в Настройки → «Проекты и промты». Укажите папку проекта, внутри которой есть каталог task/ — задачи создаются в task/<ID>/.',
      },
      {
        type: 'p',
        text: 'Создайте задачу кнопкой «Новая задача»: введите идентификатор и выберите папку проекта. SDLC Deck заранее создаст все артефакты (brief.md, plan.md, plan-review.md, implementer-report.md, review-report.md, map-diff.md, requests.http, jira-log.md, final-review.md) из шаблонов templates/ и templates/artifacts/, подставив идентификатор вместо метки TICKET в угловых скобках.',
      },
      {
        type: 'p',
        text: 'Заполните brief.md, затем по очереди остальные артефакты. Этап считается выполненным только когда файл заполнен: пока в файле остался маркер ЗАПОЛНИ или метка TICKET в угловых скобках, артефакт считается незаполненным и вердикт из него не читается.',
      },
      {
        type: 'p',
        text: 'Выберите агента для этапов в Настройках (Zed или OpenCode), откройте задачу и нажимайте «Сделать» на текущем этапе — SDLC Deck соберёт промт и передаст его агенту. Подробное руководство по экранам и этапам открывается кнопкой «Руководство» в шапке.',
      },
      {
        type: 'example',
        text: 'Порядок этапов: бриф → план → ревью плана (вердикт ПЛАН ОК) → код → ревью кода (вердикт ГОТОВО) → карта проекта → финальное ревью (вердикт МОЖНО В MR) → MR. Негативный вердикт возвращает задачу на доработку.',
      },
      {
        type: 'remember',
        text: 'Если этап не запускается, проверьте, что в предыдущих артефактах убраны все маркеры ЗАПОЛНИ и в ревью проставлен вердикт из промта.',
      },
    ],
    svg: `<svg viewBox="0 0 760 175" role="img" aria-label="Схема: скачать релиз, добавить проект, создать задачу, заполнить артефакты">
  <rect class="g-box" x="15" y="35" width="160" height="80" rx="10"/>
  <text class="g-caption" x="95" y="67" text-anchor="middle">Скачать релиз</text>
  <text class="g-caption" x="95" y="91" text-anchor="middle">кнопка DOWNLOAD</text>
  <line class="g-arrow" x1="175" y1="75" x2="196" y2="75"/>
  <polygon class="g-arrowhead" points="205,75 195,69 195,81"/>
  <rect class="g-box" x="205" y="35" width="160" height="80" rx="10"/>
  <text class="g-caption" x="285" y="67" text-anchor="middle">Добавить проект</text>
  <text class="g-caption" x="285" y="91" text-anchor="middle">папка с task/</text>
  <line class="g-arrow" x1="365" y1="75" x2="386" y2="75"/>
  <polygon class="g-arrowhead" points="395,75 385,69 385,81"/>
  <rect class="g-box" x="395" y="35" width="160" height="80" rx="10"/>
  <text class="g-caption" x="475" y="67" text-anchor="middle">Новая задача</text>
  <text class="g-caption" x="475" y="91" text-anchor="middle">все 9 артефактов</text>
  <line class="g-arrow" x1="555" y1="75" x2="576" y2="75"/>
  <polygon class="g-arrowhead" points="585,75 575,69 575,81"/>
  <rect class="g-box g-highlight" x="585" y="35" width="160" height="80" rx="10"/>
  <text class="g-caption" x="665" y="67" text-anchor="middle">Заполнить файлы</text>
  <text class="g-caption" x="665" y="91" text-anchor="middle">убрать ЗАПОЛНИ</text>
  <text class="g-caption" x="380" y="155" text-anchor="middle">Кнопка DOWNLOAD в README ведёт на актуальный релиз GitHub Releases.</text>
</svg>`,
  },
  {
    id: 'basics',
    title: 'Модель, токены и промт',
    blocks: [
      {
        type: 'p',
        text: 'Модель — это нейросеть, которая получает текст и возвращает продолжение. Она не «помнит» ваш проект сама по себе: всё, что ей нужно знать для задачи, должно оказаться в запросе.',
      },
      {
        type: 'p',
        text: 'Текст разбивается на токены — небольшие кусочки слов и символов. У модели есть контекстное окно: максимальный объём токенов, который она может прочитать и учесть за один раз. Чем длиннее запрос, тем меньше места остаётся на ответ и рассуждения.',
      },
      {
        type: 'p',
        text: 'Промт — это инструкция для модели вместе с нужным контекстом. Хороший промт не пересказывает весь проект, а задаёт роль, задачу и точные входные файлы.',
      },
      {
        type: 'example',
        text: 'Плохо: «сделай фичу». Хорошо: «Ты ревьюер плана. Прочитай task/TICKET-1/brief.md и task/TICKET-1/plan.md, верни вердикт ПЛАН ОК или ПЕРЕДЕЛАТЬ».',
      },
      {
        type: 'remember',
        text: 'Промт — это инструкция плюс минимально необходимый контекст, а не весь проект целиком.',
      },
    ],
    svg: `<svg viewBox="0 0 760 185" role="img" aria-label="Схема: текст превращается в токены, модель обрабатывает токены и возвращает ответ">
  <rect class="g-box" x="15" y="40" width="150" height="72" rx="10"/>
  <text class="g-caption" x="90" y="70" text-anchor="middle">Текст</text>
  <text class="g-caption" x="90" y="91" text-anchor="middle">промт</text>
  <line class="g-arrow" x1="170" y1="76" x2="202" y2="76"/>
  <polygon class="g-arrowhead" points="212,76 200,70 200,82"/>
  <rect class="g-box" x="220" y="40" width="150" height="72" rx="10"/>
  <text class="g-caption" x="295" y="70" text-anchor="middle">Токены</text>
  <text class="g-caption" x="295" y="91" text-anchor="middle">кусочки текста</text>
  <line class="g-arrow" x1="375" y1="76" x2="407" y2="76"/>
  <polygon class="g-arrowhead" points="417,76 405,70 405,82"/>
  <rect class="g-box" x="425" y="40" width="150" height="72" rx="10"/>
  <text class="g-caption" x="500" y="70" text-anchor="middle">Модель</text>
  <text class="g-caption" x="500" y="91" text-anchor="middle">контекстное окно</text>
  <line class="g-arrow" x1="580" y1="76" x2="612" y2="76"/>
  <polygon class="g-arrowhead" points="622,76 610,70 610,82"/>
  <rect class="g-box" x="630" y="40" width="115" height="72" rx="10"/>
  <text class="g-caption" x="687" y="70" text-anchor="middle">Ответ</text>
  <text class="g-caption" x="687" y="91" text-anchor="middle">результат</text>
  <text class="g-caption" x="380" y="155" text-anchor="middle">Чем больше лишнего контекста в промте, тем меньше места остаётся на ответ.</text>
</svg>`,
  },
  {
    id: 'agents',
    title: 'Модель и агент: роли и правила',
    blocks: [
      {
        type: 'p',
        text: 'Модель — это «мозг», который отвечает на текст. Агент — это программа (Zed, OpenCode и другие), которая сама читает файлы, запускает инструменты и отправляет модели запросы от вашего имени.',
      },
      {
        type: 'p',
        text: 'В SDLC Deck роли закреплены за этапами: исполнитель (implementer) пишет план и код, ревьюер плана (plan-reviewer) проверяет план, ревьюер кода (sdd-reviewer) проверяет изменения, хранитель карты (map-keeper) обновляет карту проекта, финальный ревьюер (final-reviewer) выносит вердикт перед MR.',
      },
      {
        type: 'p',
        text: 'Ролевой промт лежит в папке prompts (например, plan-reviewer.md). В проектном AGENTS.md описаны правила репозитория. В brief.md — сама задача. Номер задачи подставляется вместо метки TICKET в угловых скобках.',
      },
      {
        type: 'p',
        text: 'SDLC Deck не редактирует AGENTS.md, промты и шаблоны: он только читает их и собирает итоговый промт для выбранного агента.',
      },
      {
        type: 'example',
        text: 'Ревью плана: роль plan-reviewer + AGENTS.md + task/TICKET-1/brief.md и task/TICKET-1/plan.md → агент читает файлы → модель отвечает вердиктом → результат сохраняется в plan-review.md.',
      },
      {
        type: 'remember',
        text: 'Агент — это модель плюс инструменты и правила. Меняйте правила в AGENTS.md и prompts, а не в коде приложения.',
      },
    ],
    svg: `<svg viewBox="0 0 760 205" role="img" aria-label="Схема: роль, правила и бриф попадают к агенту, агент обращается к модели и записывает файлы">
  <rect class="g-box" x="15" y="35" width="180" height="92" rx="10"/>
  <text class="g-caption" x="105" y="62" text-anchor="middle">Роль + AGENTS.md</text>
  <text class="g-caption" x="105" y="82" text-anchor="middle">+ brief.md</text>
  <text class="g-caption" x="105" y="104" text-anchor="middle">контекст задачи</text>
  <line class="g-arrow" x1="200" y1="81" x2="230" y2="81"/>
  <polygon class="g-arrowhead" points="240,81 228,75 228,87"/>
  <rect class="g-box g-highlight" x="248" y="35" width="155" height="92" rx="10"/>
  <text class="g-caption" x="325" y="62" text-anchor="middle">Агент</text>
  <text class="g-caption" x="325" y="82" text-anchor="middle">читает файлы</text>
  <text class="g-caption" x="325" y="104" text-anchor="middle">вызывает инструменты</text>
  <line class="g-arrow" x1="408" y1="81" x2="438" y2="81"/>
  <polygon class="g-arrowhead" points="448,81 436,75 436,87"/>
  <rect class="g-box" x="456" y="35" width="135" height="92" rx="10"/>
  <text class="g-caption" x="523" y="62" text-anchor="middle">Модель</text>
  <text class="g-caption" x="523" y="82" text-anchor="middle">обрабатывает</text>
  <text class="g-caption" x="523" y="104" text-anchor="middle">контекст</text>
  <line class="g-arrow" x1="596" y1="81" x2="626" y2="81"/>
  <polygon class="g-arrowhead" points="636,81 624,75 624,87"/>
  <rect class="g-box" x="644" y="35" width="101" height="92" rx="10"/>
  <text class="g-caption" x="694" y="62" text-anchor="middle">Файлы</text>
  <text class="g-caption" x="694" y="82" text-anchor="middle">отчёты,</text>
  <text class="g-caption" x="694" y="104" text-anchor="middle">код</text>
  <text class="g-caption" x="380" y="168" text-anchor="middle">Промт = роль + правила проекта + задача и входные артефакты</text>
</svg>`,
  },
  {
    id: 'stages',
    title: 'Этапы, ворота и вердикты',
    blocks: [
      {
        type: 'p',
        text: 'Восемь этапов идут по порядку: Бриф → План → Ревью плана → Код → Ревью кода → Карта → Финал → MR.',
      },
      {
        type: 'p',
        text: 'Переходы закрыты воротами по вердиктам: после ревью плана нужен вердикт ПЛАН ОК, чтобы открылся этап Кода; после ревью кода — ГОТОВО, чтобы открылась Карта; после финального ревью — МОЖНО В MR, чтобы этап MR стал доступен.',
      },
      {
        type: 'p',
        text: 'Вердикты бывают парные: ПЛАН ОК / ПЕРЕДЕЛАТЬ, ГОТОВО / НА ДОРАБОТКУ, МОЖНО В MR / НЕЛЬЗЯ В MR. Отрицательный вердикт возвращает этап на доработку.',
      },
      {
        type: 'p',
        text: 'Источник правды — файлы на диске. Задача TICKET-1 лежит в папке task/TICKET-1; её состояние определяется наличием и содержимым brief.md, plan.md, plan-review.md и остальных артефактов. Переопределения в приложении — только пометки, они не меняют вычисленные статусы этапов.',
      },
      {
        type: 'example',
        text: 'Пока plan-review.md не содержит «ПЛАН ОК», этап Код заблокирован. Как только вердикт появился на диске, карточка задачи сама переедет на нужный этап.',
      },
      {
        type: 'remember',
        text: 'Статус задачи — это файлы на диске и вердикты в ревью-файлах. Скрытой базы данных нет.',
      },
    ],
    svg: `<svg viewBox="0 0 760 310" role="img" aria-label="Схема восьми этапов: бриф, план, ревью плана, код, затем ревью кода, карта, финал и MR">
  <rect class="g-box" x="20" y="20" width="150" height="64" rx="10"/>
  <text class="g-caption" x="95" y="47" text-anchor="middle">Бриф</text>
  <text class="g-caption" x="95" y="68" text-anchor="middle">человек</text>
  <line class="g-arrow" x1="172" y1="52" x2="189" y2="52"/>
  <polygon class="g-arrowhead" points="198,52 189,47 189,57"/>
  <rect class="g-box" x="200" y="20" width="150" height="64" rx="10"/>
  <text class="g-caption" x="275" y="47" text-anchor="middle">План</text>
  <text class="g-caption" x="275" y="68" text-anchor="middle">implementer</text>
  <line class="g-arrow" x1="352" y1="52" x2="369" y2="52"/>
  <polygon class="g-arrowhead" points="378,52 369,47 369,57"/>
  <rect class="g-box" x="380" y="20" width="150" height="64" rx="10"/>
  <text class="g-caption" x="455" y="47" text-anchor="middle">Ревью плана</text>
  <text class="g-caption" x="455" y="68" text-anchor="middle">plan-reviewer</text>
  <line class="g-arrow" x1="532" y1="52" x2="549" y2="52"/>
  <polygon class="g-arrowhead" points="558,52 549,47 549,57"/>
  <rect class="g-box" x="560" y="20" width="150" height="64" rx="10"/>
  <text class="g-caption" x="635" y="47" text-anchor="middle">Код</text>
  <text class="g-caption" x="635" y="68" text-anchor="middle">implementer</text>
  <path class="g-arrow" d="M635 84 L635 128 L95 128 L95 160" fill="none"/>
  <polygon class="g-arrowhead" points="95,170 90,160 100,160"/>
  <rect class="g-box" x="20" y="172" width="150" height="64" rx="10"/>
  <text class="g-caption" x="95" y="199" text-anchor="middle">Ревью кода</text>
  <text class="g-caption" x="95" y="220" text-anchor="middle">sdd-reviewer</text>
  <line class="g-arrow" x1="172" y1="204" x2="189" y2="204"/>
  <polygon class="g-arrowhead" points="198,204 189,199 189,209"/>
  <rect class="g-box" x="200" y="172" width="150" height="64" rx="10"/>
  <text class="g-caption" x="275" y="199" text-anchor="middle">Карта</text>
  <text class="g-caption" x="275" y="220" text-anchor="middle">map-keeper</text>
  <line class="g-arrow" x1="352" y1="204" x2="369" y2="204"/>
  <polygon class="g-arrowhead" points="378,204 369,199 369,209"/>
  <rect class="g-box" x="380" y="172" width="150" height="64" rx="10"/>
  <text class="g-caption" x="455" y="199" text-anchor="middle">Финал</text>
  <text class="g-caption" x="455" y="220" text-anchor="middle">final-reviewer</text>
  <line class="g-arrow" x1="532" y1="204" x2="549" y2="204"/>
  <polygon class="g-arrowhead" points="558,204 549,199 549,209"/>
  <rect class="g-box" x="560" y="172" width="150" height="64" rx="10"/>
  <text class="g-caption" x="635" y="199" text-anchor="middle">MR</text>
  <text class="g-caption" x="635" y="220" text-anchor="middle">человек</text>
  <text class="g-caption" x="380" y="268" text-anchor="middle">Ворота: ПЛАН ОК → Код · ГОТОВО → Карта · МОЖНО В MR → MR</text>
  <text class="g-caption" x="380" y="290" text-anchor="middle">Возвраты: ПЕРЕДЕЛАТЬ · НА ДОРАБОТКУ · НЕЛЬЗЯ В MR</text>
</svg>`,
  },
  {
    id: 'runners',
    title: 'Агенты: Zed и OpenCode',
    blocks: [
      {
        type: 'p',
        text: 'Агента можно запускать двумя способами. Zed запускается как GUI: SDLC Deck открывает проект, вставляет промт в чат агента и, если включена автоподача, отправляет его. OpenCode запускается через CLI: промт передаётся файлом в аргументах.',
      },
      {
        type: 'p',
        text: 'Для ревью лучше использовать свежую сессию агента, чтобы модель не опиралась на предыдущий контекст. В настройках для каждого этапа выбирается агент по умолчанию, а при запуске конкретного этапа его можно переопределить.',
      },
      {
        type: 'p',
        text: 'Кнопка «Сделать» собирает промт из роли, AGENTS.md, брифа и входных артефактов и передаёт его выбранному агенту.',
      },
      {
        type: 'p',
        text: 'Если GUI-автоматизация недоступна, промт остаётся в буфере обмена: вставьте его в чат вручную. В ленте запуска появится подсказка «Промт в буфере. Вставь его в чат агента Zed».',
      },
      {
        type: 'example',
        text: 'Бейджи доставки: gui-auto — промт отправлен в Zed автоматически; clipboard — промт в буфере, вставьте вручную; cli — OpenCode запущен через командную строку; server — режим сервера (пока недоступен).',
      },
      {
        type: 'p',
        text: 'Кнопка «Запустить всё» включает автопайплайн: SDLC Deck сам определяет следующий этап по артефактам на диске и запускает агента. Если этап вернулся на доработку (ПЕРЕДЕЛАТЬ, НА ДОРАБОТКУ, НЕЛЬЗЯ В MR) или запуск не удался, пайплайн повторяет работу с ограничением попыток и шагов, чтобы не зациклиться. Если агент не найден или этап ручной, автопайплайн останавливается с понятной ошибкой.',
      },
      {
        type: 'p',
        text: 'По каждой задаче пишется краткий отчёт task/<ID>/report.md: статусы и вердикты этапов, короткие выжимки артефактов, готовые проверочные запросы с методом, заголовками и телом и комментарий для аналитика от первого лица. Отчёт обновляется автоматически после каждого этапа и при изменении артефактов.',
      },
      {
        type: 'p',
        text: 'Одна сессия на задачу: при выборе «Одна сессия на задачу» и Zed, и OpenCode получают один идентификатор сессии на весь пайплайн (для OpenCode это аргумент --session {sessionId}), поэтому агент помнит контекст этапов внутри задачи. Для ревью отдельный контекст не накапливается между разными задачами.',
      },
      {
        type: 'remember',
        text: 'Сомневаетесь в доставке — включите подтверждение промта перед запуском и проверьте калибровку Zed в настройках.',
      },
    ],
    svg: `<svg viewBox="0 0 760 200" role="img" aria-label="Схема: SDLC Deck передаёт промт агенту Zed или OpenCode, агент работает с моделью и записывает результат на диск">
  <rect class="g-box g-highlight" x="15" y="35" width="155" height="84" rx="10"/>
  <text class="g-caption" x="92" y="64" text-anchor="middle">SDLC Deck</text>
  <text class="g-caption" x="92" y="85" text-anchor="middle">собирает промт</text>
  <text class="g-caption" x="92" y="104" text-anchor="middle">и выбирает агента</text>
  <line class="g-arrow" x1="172" y1="77" x2="202" y2="77"/>
  <polygon class="g-arrowhead" points="212,77 200,71 200,83"/>
  <rect class="g-box" x="220" y="35" width="155" height="84" rx="10"/>
  <text class="g-caption" x="297" y="64" text-anchor="middle">Zed / OpenCode</text>
  <text class="g-caption" x="297" y="85" text-anchor="middle">GUI или CLI</text>
  <text class="g-caption" x="297" y="104" text-anchor="middle">новая сессия для ревью</text>
  <line class="g-arrow" x1="377" y1="77" x2="407" y2="77"/>
  <polygon class="g-arrowhead" points="417,77 405,71 405,83"/>
  <rect class="g-box" x="425" y="35" width="155" height="84" rx="10"/>
  <text class="g-caption" x="502" y="64" text-anchor="middle">Агент</text>
  <text class="g-caption" x="502" y="85" text-anchor="middle">читает и пишет</text>
  <text class="g-caption" x="502" y="104" text-anchor="middle">запускает проверки</text>
  <line class="g-arrow" x1="582" y1="77" x2="612" y2="77"/>
  <polygon class="g-arrowhead" points="622,77 610,71 610,83"/>
  <rect class="g-box" x="630" y="35" width="115" height="84" rx="10"/>
  <text class="g-caption" x="687" y="64" text-anchor="middle">Диск</text>
  <text class="g-caption" x="687" y="85" text-anchor="middle">task/</text>
  <text class="g-caption" x="687" y="104" text-anchor="middle">TICKET-1</text>
  <text class="g-caption" x="380" y="166" text-anchor="middle">Промт уходит агенту, агент читает и пишет файлы, результат остаётся на диске</text>
</svg>`,
  },
  {
    id: 'safety',
    title: 'Безопасность и границы приложения',
    blocks: [
      {
        type: 'p',
        text: 'SDLC Deck — локальное приложение-оркестратор. Оно работает с файлами проектов на вашем диске и не выполняет git-операции: никаких коммитов, пушей и удаления веток из приложения.',
      },
      {
        type: 'p',
        text: 'Приложение не редактирует промты, шаблоны, AGENTS.md и .gitignore. Эти файлы — ваши правила и шаблоны; SDLC Deck только читает их.',
      },
      {
        type: 'p',
        text: 'Собственного HTTP-сервера и базы данных нет. Настройки, история и логи хранятся вне репозитория проекта: в %APPDATA%\\sdlc-deck на Windows и ~/.config/sdlc-deck на Linux и macOS. Путь к конфигу можно переопределить переменной SDLC_DECK_CONFIG.',
      },
      {
        type: 'p',
        text: 'Сеть используется только для Jira и только если она включена в настройках. Адрес и учётные данные берутся из переменных окружения (JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN) и не сохраняются в конфиге.',
      },
      {
        type: 'example',
        text: 'Временные файлы промтов создаются в системной временной папке (os.tmpdir()/sdlc-deck), а не в вашем репозитории.',
      },
      {
        type: 'remember',
        text: 'Приложение не трогает ваши репозитории и секреты: только читает задачи, пишет промты во временную папку и запускает выбранного агента.',
      },
    ],
    svg: `<svg viewBox="0 0 760 335" role="img" aria-label="Схема ограничений: SDLC Deck не делает git-операций, не меняет правила, хранит данные вне репозитория и использует сеть только для Jira">
  <line class="g-link" x1="280" y1="150" x2="235" y2="92"/>
  <line class="g-link" x1="480" y1="150" x2="525" y2="92"/>
  <line class="g-link" x1="280" y1="185" x2="235" y2="238"/>
  <line class="g-link" x1="480" y1="185" x2="525" y2="238"/>
  <rect class="g-box" x="20" y="18" width="220" height="74" rx="10"/>
  <text class="g-caption" x="130" y="43" text-anchor="middle">Без git-операций</text>
  <text class="g-caption" x="130" y="62" text-anchor="middle">никаких commit и push,</text>
  <text class="g-caption" x="130" y="79" text-anchor="middle">удаления веток</text>
  <rect class="g-box" x="520" y="18" width="220" height="74" rx="10"/>
  <text class="g-caption" x="630" y="43" text-anchor="middle">Не трогает правила</text>
  <text class="g-caption" x="630" y="62" text-anchor="middle">prompts, templates,</text>
  <text class="g-caption" x="630" y="79" text-anchor="middle">AGENTS.md, .gitignore</text>
  <rect class="g-box g-highlight" x="275" y="130" width="210" height="74" rx="10"/>
  <text class="g-caption" x="380" y="158" text-anchor="middle">SDLC Deck</text>
  <text class="g-caption" x="380" y="179" text-anchor="middle">оркестратор этапов</text>
  <rect class="g-box" x="20" y="238" width="220" height="80" rx="10"/>
  <text class="g-caption" x="130" y="263" text-anchor="middle">Данные вне репозитория</text>
  <text class="g-caption" x="130" y="282" text-anchor="middle">%APPDATA%\\sdlc-deck</text>
  <text class="g-caption" x="130" y="300" text-anchor="middle">~/.config/sdlc-deck</text>
  <rect class="g-box" x="520" y="238" width="220" height="80" rx="10"/>
  <text class="g-caption" x="630" y="263" text-anchor="middle">Сеть только для Jira</text>
  <text class="g-caption" x="630" y="282" text-anchor="middle">если включена в настройках</text>
  <text class="g-caption" x="630" y="300" text-anchor="middle">учётные данные из env</text>
</svg>`,
  },
];

if (typeof module !== 'undefined' && module.exports) module.exports = { GUIDE_PAGES };
if (typeof window !== 'undefined') window.GUIDE_PAGES = GUIDE_PAGES;
