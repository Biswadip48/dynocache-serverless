# DynoCache on AWS — simple Windows guide

You will double-click three files. That's it.

| File | What it does |
|---|---|
| `deploy.bat` | Creates the AWS server (asks you to type `yes` first) |
| `open-dashboard.bat` | Opens the DynoCache dashboard in your browser |
| `destroy.bat` | Deletes the server so AWS stops charging |

**Cost:** about $0.04 per hour while the server exists (roughly $1 a day).
Always run `destroy.bat` when you're finished.

---

## Part A — for the AWS account owner (one time)

Create a user with keys for your friend:

1. Sign in at https://console.aws.amazon.com and search for **IAM**.
2. **Users → Create user**. Name: `dynocache-terraform`. Leave console access off. **Next**.
3. **Attach policies directly**, tick **AmazonEC2FullAccess**, **Next → Create user**.
4. Click the new user → **Security credentials** tab → **Create access key**
   → choose **Command Line Interface (CLI)** → tick the checkbox → **Create access key**.
5. You now see an **Access key** (starts with `AKIA`) and a **Secret access key**.
   The secret is shown only once, so click **Download .csv file**.

Give these two keys to your friend privately (in person, or a password-manager
share). Don't send them in a group chat or public place.

---

## Part B — for the person running it (Windows)

### 1. Unzip

Right-click `dynocache-terraform.zip` → **Extract All** → open the
`terraform` folder.

### 2. Deploy

Double-click **`deploy.bat`**.

- If Windows says *"Windows protected your PC"*, click **More info → Run anyway**.
- Nothing to install: Terraform (`terraform.exe`) is already in the folder.
- **Notepad opens.** Paste the two keys between the quotes, like this,
  then **save (Ctrl+S) and close Notepad**:

  ```
  aws_access_key = "AKIA................"
  aws_secret_key = "........................................"
  ```

- It shows a plan. The first time it should end with
  **`Plan: 3 to add, 0 to change, 0 to destroy`**.
  Type **`yes`** and press Enter to create the server, or anything else to cancel.

### 3. Wait about 10–15 minutes

The server installs everything by itself.

### 4. Open the dashboard

Double-click **`open-dashboard.bat`**.

- If it says **Not ready yet**, wait a few minutes and double-click it again.
- When ready, your browser opens **http://localhost:5173**.
- **Keep the black window open** while using the dashboard. Close it when done.

### 5. Get the graphs and results for your paper

Every time a run finishes (**Start Workload** or **Run All Baselines**), the
browser automatically downloads a file like
`dynocache-results-dynocache-....zip` to your **Downloads** folder.
You can also download it any time from the **📄 Export Report** tab →
**Paper Bundle (.zip) → Download .zip**.

Inside the zip:

| Folder / file | Use it for |
|---|---|
| `figures/*.png` | Insert straight into Word (300 DPI, white background, print-friendly) |
| `figures/*.svg` | Vector version for LaTeX/Overleaf (or convert to PDF) |
| `data/summary_by_mode.csv` | Averages per baseline: copy into your results table |
| `data/results_timeseries.csv` | Every data point, opens in Excel |
| `report.md`, `README.txt` | Methodology, statistics, and a suggested caption per figure |

**Run All Baselines** also produces `fig5_baseline_comparison`, a bar chart
comparing B1 / B2 / B3. Turn the automatic download off in **⚙️ Settings**.

Download the results **before** running `destroy.bat`; they live only in your browser.

### 6. When finished — delete the server

Double-click **`destroy.bat`**, check the list (3 items), type **`yes`**.
Billing stops. You can run `deploy.bat` again any time to recreate it.

---

## If something goes wrong

| Problem | Fix |
|---|---|
| `InvalidClientTokenId` or `SignatureDoesNotMatch` | Keys are wrong. Open `terraform.tfvars` in Notepad, fix them, run `deploy.bat` again. |
| `UnauthorizedOperation` | The IAM user is missing **AmazonEC2FullAccess** (Part A, step 3). |
| `open-dashboard.bat` times out | Your internet IP changed (new Wi-Fi). Run `deploy.bat` again and type `yes`; it updates the firewall. |
| Dashboard loads but charts stay empty | Wait a couple of minutes, then click **Start Experiment**. |

**Keep `terraform.tfvars` private.** It holds the AWS keys. Don't email it,
upload it, or put it on GitHub (it's already excluded from git). When the
project is over, the account owner should delete the access key in IAM.

---

## Details (for the curious)

- Server: Ubuntu 24.04, `t3.medium` (4 GB RAM + 2 GB swap), 30 GB disk, in `us-east-1`.
  Change the region in `terraform.tfvars` (e.g. `region = "ap-south-1"`).
  Add `instance_type = "t3.large"` there if pods run out of memory.
- On first boot it installs Docker, kind, kubectl, Python and Node 22, clones
  https://github.com/VaishnavAnand02/Dynocache, starts the control API and
  dashboard, and runs `kind/setup.sh`. Log: `/var/log/dynocache-setup.log`.
- Only SSH (port 22) is open, and only to your IP. `open-dashboard.bat` uses an
  SSH tunnel for ports 5173 and 8000, so the app code runs unchanged.
- The SSH key is created once at `%USERPROFILE%\.ssh\dynocache` and never leaves the PC.
- To SSH in yourself: `terraform output -raw ssh_command` (from this folder).
