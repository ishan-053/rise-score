require("dotenv").config();

const express = require("express");
const pool = require("./config/db");
const verifyToken = require("./middleware/authMiddleware");

const app = express();



app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static("public"));
app.set("view engine", "ejs");


const PORT = process.env.PORT || 3000;

app.get("/", (req, res) => {
    res.render("home");
});

app.get("/recruitment", async (req, res) => {
    try {
        const result = await pool.query(
            "SELECT is_open FROM recruitment_settings WHERE id = 1"
        );

        res.render("recruitment", {
            isOpen: result.rows[0].is_open
        });
    } catch (error) {
        console.error("Recruitment page error:", error);
        res.status(500).send("Failed to load the recruitment form");
    }
});

app.post("/api/recruitment-applications", async (req, res) => {
    const fields = [
        "name",
        "email",
        "phone",
        "college",
        "department",
        "study_year",
        "preferred_team",
        "skills",
        "experience",
        "linkedin_url",
        "motivation"
    ];
    const application = {};

    for (const field of fields) {
        application[field] = String(req.body[field] || "").trim();
    }

    const requiredFields = [
        "name",
        "email",
        "phone",
        "college",
        "department",
        "study_year",
        "preferred_team",
        "skills",
        "motivation"
    ];

    if (requiredFields.some(field => !application[field]) ||
        req.body.privacy_consent !== true) {
        return res.status(400).json({
            error: "Please complete all required fields and confirm the privacy notice"
        });
    }

    if (application.name.length > 100 ||
        application.email.length > 254 ||
        application.phone.length > 30 ||
        application.college.length > 150 ||
        application.department.length > 100 ||
        application.study_year.length > 30 ||
        application.preferred_team.length > 100 ||
        application.skills.length > 1000 ||
        application.experience.length > 2000 ||
        application.linkedin_url.length > 500 ||
        application.motivation.length > 2000) {
        return res.status(400).json({
            error: "One or more fields exceed the allowed length"
        });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(application.email)) {
        return res.status(400).json({ error: "Enter a valid email address" });
    }

    if (application.linkedin_url) {
        try {
            const url = new URL(application.linkedin_url);
            if (url.protocol !== "https:" && url.protocol !== "http:") {
                throw new Error("Invalid URL protocol");
            }
        } catch (error) {
            return res.status(400).json({
                error: "Enter a valid LinkedIn or portfolio URL"
            });
        }
    }

    const client = await pool.connect();

    try {
        await client.query("BEGIN");
        const settings = await client.query(
            "SELECT is_open FROM recruitment_settings WHERE id = 1 FOR UPDATE"
        );

        if (!settings.rows[0].is_open) {
            await client.query("ROLLBACK");
            return res.status(403).json({
                error: "Recruitment applications are currently closed"
            });
        }

        await client.query(
            `INSERT INTO recruitment_applications
                (name, email, phone, college, department, study_year,
                 preferred_team, skills, experience, linkedin_url, motivation,
                 privacy_consent)
             VALUES ($1, LOWER($2), $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [
                application.name,
                application.email,
                application.phone,
                application.college,
                application.department,
                application.study_year,
                application.preferred_team,
                application.skills,
                application.experience || null,
                application.linkedin_url || null,
                application.motivation,
                req.body.privacy_consent
            ]
        );

        await client.query("COMMIT");
        return res.status(201).json({
            message: "Your application has been submitted successfully"
        });
    } catch (error) {
        await client.query("ROLLBACK");

        if (error.code === "23505") {
            return res.status(409).json({
                error: "An application with this email has already been submitted"
            });
        }

        console.error("Recruitment application error:", error);
        return res.status(500).json({
            error: "Failed to submit your application"
        });
    } finally {
        client.release();
    }
});

app.post("/api/recruitment/status", verifyToken, async (req, res) => {
    if (typeof req.body.is_open !== "boolean") {
        return res.status(400).json({ error: "A valid form status is required" });
    }

    try {
        const result = await pool.query(
            `UPDATE recruitment_settings
             SET is_open = $1, updated_at = NOW()
             WHERE id = 1
             RETURNING is_open`,
            [req.body.is_open]
        );

        res.json({ isOpen: result.rows[0].is_open });
    } catch (error) {
        console.error("Recruitment status update error:", error);
        res.status(500).json({ error: "Failed to update recruitment status" });
    }
});

app.get("/api/recruitment-applications/export", verifyToken, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT id, name, email, phone, college, department, study_year,
                   preferred_team, skills, experience, linkedin_url, motivation,
                   privacy_consent, application_status, created_at
            FROM recruitment_applications
            ORDER BY created_at DESC
        `);
        const columns = [
            ["id", "Application ID"],
            ["name", "Name"],
            ["email", "Email"],
            ["phone", "Phone"],
            ["college", "College"],
            ["department", "Department / Course"],
            ["study_year", "Year of Study"],
            ["preferred_team", "Area of Interest"],
            ["skills", "Skills"],
            ["experience", "Relevant Experience"],
            ["linkedin_url", "LinkedIn / Portfolio"],
            ["motivation", "Motivation"],
            ["privacy_consent", "Contact Consent"],
            ["application_status", "Status"],
            ["created_at", "Submitted At"]
        ];
        const escapeCsvCell = value => {
            let text = value instanceof Date
                ? value.toISOString()
                : String(value ?? "");
            if (/^[\t\r\n ]*[=+\-@]/.test(text)) {
                text = "'" + text;
            }
            return `"${text.replace(/"/g, '""')}"`;
        };
        const lines = [
            columns.map(([, label]) => escapeCsvCell(label)).join(","),
            ...result.rows.map(application =>
                columns.map(([key]) => escapeCsvCell(application[key])).join(",")
            )
        ];

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader(
            "Content-Disposition",
            'attachment; filename="rise-recruitment-applications.csv"'
        );
        res.send("\uFEFF" + lines.join("\r\n"));
    } catch (error) {
        console.error("Recruitment export error:", error);
        res.status(500).json({ error: "Failed to export recruitment applications" });
    }
});



app.get("/test-db", async (req, res) => {
    try {
        const result = await pool.query("SELECT NOW()");
        console.log(result.rows);
        res.json(result.rows);
    } catch (err) {
        console.error("Database error:", err);
        res.status(500).json({ error: err.message });
    }
});

app.get("/api/members", async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT id, name, department
            FROM members
            ORDER BY id
        `);

        res.json(result.rows);

    } catch (error) {
        console.error("Members API error:", error);

        res.status(500).json({
            error: error.message
        });
    }
});

app.get("/api/leaderboard", async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT 
                m.id,
                m.name,
                m.department,
                COALESCE(SUM(p.points), 0) AS total_points
            FROM members m
            LEFT JOIN points p ON m.id = p.member_id
            GROUP BY m.id, m.name, m.department
            ORDER BY total_points DESC
        `);
        res.json(result.rows);
    }
    catch (err) {
        console.error("Database error:", err);
        res.status(500).json({ error: err.message });
    }
});



// Leaderboard page
app.get("/score", async (req, res) => {
    try {
        const result = await pool.query(`
             SELECT
        m.id,
        m.name,
        m.department,
        COALESCE(SUM(p.points), 0) AS total_points,
        RANK() OVER (
            ORDER BY COALESCE(SUM(p.points), 0) DESC
        ) AS rank
    FROM members m
    LEFT JOIN points p
        ON m.id = p.member_id
    GROUP BY m.id, m.name, m.department
    ORDER BY rank;`);

        res.render("leaderboard", {
            members: result.rows
        })
    }
    catch (err) {
        console.error("Leaderboard Page Error:", err);
        res.status(500).send("Something went wrong...!");
    }
});

//Authentication

app.get("/head/login", (req, res) => {
    res.render("login");
});

//Head Dashboard

app.get("/head/dashboard", verifyToken, async (req, res) => {
    try {
        const [membersResult, settingsResult, applicationsResult] = await Promise.all([
            pool.query(`
            SELECT id, name, department
            FROM members
            ORDER BY name
        `),
            pool.query("SELECT is_open FROM recruitment_settings WHERE id = 1"),
            pool.query(`
                SELECT id, name, email, phone, college, department, study_year,
                       preferred_team, skills, experience, linkedin_url, motivation,
                               application_status, created_at
                FROM recruitment_applications
                ORDER BY created_at DESC
            `)
        ]);

        res.render("head-dashboard", {
            user: req.user,
            members: membersResult.rows,
            recruitmentOpen: settingsResult.rows[0].is_open,
            applications: applicationsResult.rows
        });

    } catch (error) {
        console.error("Dashboard error:", error);
        res.status(500).send("Failed to load dashboard");
    }
});

app.post("/api/points", verifyToken, async (req, res) => {

    try {

        const { member_id, points, reason } = req.body;

        // Validate required fields
        if (!member_id || points === undefined || !reason) {
            return res.status(400).json({
                error: "Member, points and reason are required"
            });
        }

        // Validate points
        if (!Number.isInteger(Number(points)) || Number(points) <= 0) {
            return res.status(400).json({
                error: "Points must be a positive integer"
            });
        }

        // Check member exists
        const memberResult = await pool.query(
            "SELECT id, name FROM members WHERE id = $1",
            [member_id]
        );

        if (memberResult.rows.length === 0) {
            return res.status(404).json({
                error: "Member not found"
            });
        }

        // Insert points
        const result = await pool.query(
            `INSERT INTO points
                (member_id, points, reason, awarded_by)
             VALUES
                ($1, $2, $3, $4)
             RETURNING *`,
            [
                member_id,
                Number(points),
                reason.trim(),
                req.head.name
            ]
        );

        res.status(201).json({
            message: "Points awarded successfully",
            point: result.rows[0]
        });

    } catch (error) {

        console.error("Add points error:", error);

        res.status(500).json({
            error: "Failed to award points"
        });

    }

});

app.post("/api/members", verifyToken, async (req, res) => {

    try {

        const { name, department, email } = req.body;

        // Validate
        if (!name || !department || !email) {
            return res.status(400).json({
                error: "Name, department and email are required"
            });
        }

        // Basic email validation
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if (!emailRegex.test(email)) {
            return res.status(400).json({
                error: "Invalid email address"
            });
        }

        // Check duplicate email
        const existingMember = await pool.query(
            `SELECT id FROM members WHERE LOWER(email) = LOWER($1)`,
            [email.trim()]
        );

        if (existingMember.rows.length > 0) {
            return res.status(409).json({
                error: "A member with this email already exists"
            });
        }

        // Insert member
        const result = await pool.query(
            `INSERT INTO members
        (name, department, email)
     VALUES
        ($1, $2, $3)
     RETURNING id, name, department, email`,
            [
                name.trim(),
                department.trim(),
                email.trim().toLowerCase()
            ]
        );

        res.status(201).json({
            message: "Member added successfully",
            member: result.rows[0]
        });

    } catch (error) {

        console.error("Add member error:", error);

        res.status(500).json({
            error: "Failed to add member"
        });

    }
});

async function initializeRecruitmentTables() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS recruitment_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            is_open BOOLEAN NOT NULL DEFAULT TRUE,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        INSERT INTO recruitment_settings (id)
        VALUES (1)
        ON CONFLICT (id) DO NOTHING
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS recruitment_applications (
            id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            name VARCHAR(100) NOT NULL,
            email VARCHAR(254) NOT NULL,
            phone VARCHAR(30) NOT NULL,
            college VARCHAR(150) NOT NULL,
            department VARCHAR(100) NOT NULL,
            study_year VARCHAR(30) NOT NULL,
            preferred_team VARCHAR(100) NOT NULL,
            skills VARCHAR(1000) NOT NULL,
            experience VARCHAR(2000),
            linkedin_url VARCHAR(500),
            motivation VARCHAR(2000) NOT NULL,
            privacy_consent BOOLEAN NOT NULL DEFAULT TRUE,
            application_status VARCHAR(30) NOT NULL DEFAULT 'New',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS recruitment_applications_email_unique
        ON recruitment_applications (LOWER(email))
    `);
}

initializeRecruitmentTables()
    .then(() => {
        app.listen(PORT, () => {
            console.log(`Rise-Score running on port ${PORT}`);
        });
    })
    .catch(error => {
        console.error("Failed to initialize recruitment tables:", error);
        process.exitCode = 1;
    });