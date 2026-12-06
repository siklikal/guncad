<script lang="ts">
	import { Button } from '$lib/components/ui/button/index.js';
	import Fa from 'svelte-fa';
	import { faXmark, faCheck, faInfinity } from '@fortawesome/free-solid-svg-icons';
	import { Loader2 } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { auth, user } from '$lib/stores/auth';
	import AccountNumberCard from '$lib/components/AccountNumberCard.svelte';
	import {
		formatAccountNumber,
		formatAccountNumberInput,
		normalizeAccountNumber,
		isValidAccountNumber
	} from '$lib/utils/accountNumber';

	let {
		isOpen = $bindable(false),
		modelId,
		modelTitle,
		onSuccess = () => {}
	}: {
		isOpen: boolean;
		modelId: string;
		modelTitle: string;
		onSuccess?: () => void;
	} = $props();

	import { env } from '$env/dynamic/public';

	let processing = $state(false);
	let error = $state('');
	let firstName = $state('');
	let lastName = $state('');
	let cardNumber = $state(
		env.PUBLIC_ADN_TEST_CARD_NUMBER
			? env.PUBLIC_ADN_TEST_CARD_NUMBER.replace(/\D/g, '')
					.slice(0, 16)
					.replace(/(.{4})/g, '$1 ')
					.trim()
			: ''
	);
	let expiryMonth = $state(env.PUBLIC_ADN_TEST_CARD_EXPIRATION_MONTH || '');
	let expiryYear = $state(env.PUBLIC_ADN_TEST_CARD_EXPIRATION_YEAR || '');
	let cardCode = $state(env.PUBLIC_ADN_TEST_CARD_CODE_NUMBER || '');
	let zipCode = $state(env.PUBLIC_ADN_TEST_CARD_ZIP_CODE || '');

	// Account option state
	type AccountOption = 'instant' | 'new_account' | 'existing_account';
	let accountOption = $state<AccountOption>('instant');
	let generatedAccountNumber = $state('');
	let generatedUserId = $state('');
	let generatingAccount = $state(false);
	let accountGenerated = $state(false);
	let existingAccountNumber = $state('');
	let usCertified = $state(false);
	let purchaseSuccess = $state(false);

	// Check if user is logged in
	let isLoggedIn = $derived($user !== null);

	// Disable purchase button when generating account or when new account selected but not yet generated
	let purchaseDisabled = $derived(
		processing ||
			generatingAccount ||
			!usCertified ||
			(!isLoggedIn && accountOption === 'new_account' && !accountGenerated)
	);

	// Get price from environment variable
	const price = env.PUBLIC_MODEL_PURCHASE_PRICE || '5.00';
	const priceFormatted = `$${parseFloat(price).toFixed(2)}`;

	function closeModal() {
		if (!processing && !purchaseSuccess) {
			isOpen = false;
			error = '';
			firstName = '';
			lastName = '';
			cardNumber = '';
			expiryMonth = '';
			expiryYear = '';
			cardCode = '';
			zipCode = '';
			accountOption = 'instant';
			generatedAccountNumber = '';
			generatedUserId = '';
			generatingAccount = false;
			accountGenerated = false;
			existingAccountNumber = '';
			usCertified = false;
			purchaseSuccess = false;
		}
	}

	async function handleGenerateAccount() {
		generatingAccount = true;
		error = '';

		try {
			const result = await auth.createAccount(true);

			if (result.error) {
				error = result.error.message;
				return;
			}

			generatedAccountNumber = formatAccountNumber(result.data.accountNumber);
			// We need the user_id — sign in immediately to get a session, then extract user_id
			const loginResult = await auth.signIn(result.data.accountNumber);
			if (loginResult.error) {
				error = 'Account created but failed to activate. Please save your number and try again.';
				return;
			}

			// Fetch session to get user ID
			const sessionRes = await fetch('/api/account/session');
			const sessionData = await sessionRes.json();
			generatedUserId = sessionData.user?.id || '';

			accountGenerated = true;
		} catch (err) {
			error = 'Failed to generate account. Please try again.';
			console.error('[Payment] Account generation error:', err);
		} finally {
			generatingAccount = false;
		}
	}

	function handleExistingAccountInput(value: string) {
		existingAccountNumber = formatAccountNumberInput(value);
	}

	function handleExistingAccountPaste(event: ClipboardEvent) {
		event.preventDefault();
		const pasted = event.clipboardData?.getData('text') ?? '';
		existingAccountNumber = formatAccountNumberInput(pasted);
	}

	async function handleSubmit(e: Event) {
		e.preventDefault();
		processing = true;
		error = '';

		try {
			let existingUserId: string | undefined;

			// If logged in, use the session user's ID directly
			if (isLoggedIn) {
				// Skip account option logic — purchase saves to current account
			} else if (accountOption === 'existing_account') {
				const normalized = normalizeAccountNumber(existingAccountNumber);
				if (!isValidAccountNumber(normalized)) {
					error = 'Account number must be 16 digits';
					processing = false;
					return;
				}

				// Validate account exists and is active
				const validateRes = await fetch('/api/account/validate', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ accountNumber: normalized })
				});

				const validateData = await validateRes.json();

				if (!validateData.valid) {
					toast.error(validateData.error || 'Account validation failed');
					processing = false;
					return;
				}

				existingUserId = validateData.userId;
			}

			// Step 1: Prepare card data for Accept.js tokenization
			const secureData = {
				cardData: {
					cardNumber: cardNumber.replace(/\s/g, ''),
					month: expiryMonth,
					year: expiryYear,
					cardCode: cardCode
				},
				authData: {
					clientKey: env.PUBLIC_ADN_PUBLIC_CLIENT_KEY,
					apiLoginID: env.PUBLIC_ADN_API_LOGIN_ID
				}
			};

			// Step 2: Call Accept.js to tokenize the card data
			const tokenResponse = await new Promise<any>((resolve, reject) => {
				(window as any).Accept.dispatchData(secureData, (response: any) => {
					if (response.messages.resultCode === 'Error') {
						const errorMsg = response.messages.message.map((msg: any) => msg.text).join(', ');
						reject(new Error(errorMsg));
					} else {
						resolve(response);
					}
				});
			});

			console.log('[Payment] Tokenization successful, processing payment...');

			// Step 3: Build payment body based on account option
			const paymentBody: Record<string, any> = {
				opaqueDataDescriptor: tokenResponse.opaqueData.dataDescriptor,
				opaqueDataValue: tokenResponse.opaqueData.dataValue,
				modelId: modelId,
				modelTitle: modelTitle,
				firstName: firstName,
				lastName: lastName,
				zipCode: zipCode
			};

			if (isLoggedIn) {
				paymentBody.userId = $user!.id;
			} else if (accountOption === 'instant') {
				paymentBody.guestPurchase = true;
			} else if (accountOption === 'new_account') {
				paymentBody.userId = generatedUserId;
			} else if (accountOption === 'existing_account') {
				paymentBody.userId = existingUserId;
			}

			// Step 4: Send tokenized payment data to our server
			const paymentResponse = await fetch('/api/process-payment', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(paymentBody)
			});

			const paymentData = await paymentResponse.json();

			if (!paymentResponse.ok || !paymentData.success) {
				throw new Error(paymentData.error || 'Payment processing failed');
			}

			console.log('[Payment] Payment successful:', paymentData.transactionId);

			// Step 5: Auto-login for existing account option (skip if already logged in)
			if (!isLoggedIn && accountOption === 'existing_account') {
				const loginResult = await auth.signIn(existingAccountNumber);
				if (loginResult.error) {
					console.error('[Payment] Auto-login failed:', loginResult.error);
				}
			}

			// Step 6: Show success state, then close and trigger download
			purchaseSuccess = true;
			setTimeout(() => {
				purchaseSuccess = false;
				isOpen = false;
				onSuccess();
			}, 2000);
		} catch (err) {
			console.error('[Payment] Payment error:', err);
			error = err instanceof Error ? err.message : 'Payment failed';
		} finally {
			processing = false;
		}
	}

	// Close modal when clicking backdrop
	function handleBackdropClick(e: MouseEvent) {
		if (e.target === e.currentTarget) {
			closeModal();
		}
	}

	// Auto-format month input (max 12)
	function handleMonthInput(e: Event) {
		const input = e.target as HTMLInputElement;
		let value = input.value.replace(/\D/g, '');

		if (parseInt(value) > 12) {
			value = '12';
		}
		if (value.length === 2 && parseInt(value) <= 12) {
			expiryMonth = value;
		} else if (value.length === 1) {
			expiryMonth = value;
		} else {
			expiryMonth = value.slice(0, 2);
		}
	}

	// Auto-format year input (last 2 digits)
	function handleYearInput(e: Event) {
		const input = e.target as HTMLInputElement;
		const value = input.value.replace(/\D/g, '');
		expiryYear = value.slice(0, 2);
	}

	// Auto-format ZIP code
	function handleZipInput(e: Event) {
		const input = e.target as HTMLInputElement;
		const value = input.value.replace(/\D/g, '');
		zipCode = value.slice(0, 5);
	}

	// Auto-format card number with 4-digit spacing
	function formatCardNumber(raw: string): string {
		const digits = raw.replace(/\D/g, '').slice(0, 16);
		return digits.replace(/(.{4})/g, '$1 ').trim();
	}

	function handleCardNumberInput(e: Event) {
		const input = e.target as HTMLInputElement;
		cardNumber = formatCardNumber(input.value);
	}

	function handleCardNumberPaste(e: ClipboardEvent) {
		e.preventDefault();
		const pasted = e.clipboardData?.getData('text') ?? '';
		cardNumber = formatCardNumber(pasted);
	}
</script>

{#if isOpen}
	<!-- Backdrop -->
	<div
		class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
		role="presentation"
	>
		<!-- Modal -->
		<div
			class="relative max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border border-neutral-700 bg-neutral-900 shadow-xl"
		>
			{#if purchaseSuccess}
				<!-- Success State -->
				<div class="flex flex-col items-center justify-center gap-4 px-6 py-16">
					<div class="flex h-16 w-16 items-center justify-center rounded-full bg-green-500">
						<Fa icon={faCheck} class="text-2xl text-white" />
					</div>
					<h2 class="text-xl font-bold">Purchase Successful!</h2>
					<p class="text-sm text-neutral-400">Your download will begin shortly...</p>
				</div>
			{:else}
				<!-- Close Button -->
				<button
					type="button"
					onclick={closeModal}
					disabled={processing}
					class="absolute top-4 right-4 z-10 rounded-full p-2 text-neutral-400 hover:bg-neutral-800 hover:text-white disabled:opacity-50"
					aria-label="Close modal"
				>
					<Fa icon={faXmark} class="text-xl" />
				</button>

				<!-- Header -->
				<div class="border-b border-neutral-700 px-6 py-4">
					<h2 class="text-xl font-bold">Purchase Model — {priceFormatted}</h2>
				</div>

				<!-- Content -->
				<div class="p-6 pt-4">
					<!-- Payment Form -->
					<form onsubmit={handleSubmit} class="space-y-3">
						<!-- Name -->
						<div class="grid grid-cols-2 gap-3">
							<div>
								<label for="firstName" class="mb-1 block text-sm font-medium">First Name</label>
								<input
									type="text"
									id="firstName"
									bind:value={firstName}
									disabled={processing}
									required
									class="w-full rounded-lg border border-neutral-700 bg-neutral-800 px-4 py-2.5 text-white placeholder-neutral-500 focus:border-blue-500 focus:outline-none disabled:opacity-50"
								/>
							</div>
							<div>
								<label for="lastName" class="mb-1 block text-sm font-medium">Last Name</label>
								<input
									type="text"
									id="lastName"
									bind:value={lastName}
									disabled={processing}
									required
									class="w-full rounded-lg border border-neutral-700 bg-neutral-800 px-4 py-2.5 text-white placeholder-neutral-500 focus:border-blue-500 focus:outline-none disabled:opacity-50"
								/>
							</div>
						</div>

						<!-- Card Number -->
						<div>
							<label for="cardNumber" class="mb-1 block text-sm font-medium">Card Number</label>
							<input
								type="text"
								id="cardNumber"
								value={cardNumber}
								oninput={handleCardNumberInput}
								onpaste={handleCardNumberPaste}
								disabled={processing}
								required
								maxlength="19"
								inputmode="numeric"
								class="w-full rounded-lg border border-neutral-700 bg-neutral-800 px-4 py-2.5 text-white placeholder-neutral-500 focus:border-blue-500 focus:outline-none disabled:opacity-50"
							/>
						</div>

						<!-- Expiry -->
						<div class="grid grid-cols-2 gap-3">
							<div>
								<label for="expiryMonth" class="mb-1 block text-sm font-medium">Month</label>
								<input
									type="text"
									id="expiryMonth"
									bind:value={expiryMonth}
									oninput={handleMonthInput}
									disabled={processing}
									required
									maxlength="2"
									pattern="[0-9]*"
									inputmode="numeric"
									class="w-full rounded-lg border border-neutral-700 bg-neutral-800 px-4 py-2.5 text-white placeholder-neutral-500 focus:border-blue-500 focus:outline-none disabled:opacity-50"
								/>
							</div>
							<div>
								<label for="expiryYear" class="mb-1 block text-sm font-medium">Year</label>
								<input
									type="text"
									id="expiryYear"
									bind:value={expiryYear}
									oninput={handleYearInput}
									disabled={processing}
									required
									maxlength="2"
									pattern="[0-9]*"
									inputmode="numeric"
									class="w-full rounded-lg border border-neutral-700 bg-neutral-800 px-4 py-2.5 text-white placeholder-neutral-500 focus:border-blue-500 focus:outline-none disabled:opacity-50"
								/>
							</div>
						</div>

						<!-- CVV + ZIP -->
						<div class="grid grid-cols-2 gap-3">
							<div>
								<label for="cardCode" class="mb-1 block text-sm font-medium">CVV</label>
								<input
									type="text"
									id="cardCode"
									bind:value={cardCode}
									disabled={processing}
									required
									maxlength="4"
									pattern="[0-9]*"
									inputmode="numeric"
									class="w-full rounded-lg border border-neutral-700 bg-neutral-800 px-4 py-2.5 text-white placeholder-neutral-500 focus:border-blue-500 focus:outline-none disabled:opacity-50"
								/>
							</div>
							<div>
								<label for="zipCode" class="mb-1 block text-sm font-medium">Billing ZIP</label>
								<input
									type="text"
									id="zipCode"
									bind:value={zipCode}
									oninput={handleZipInput}
									disabled={processing}
									required
									maxlength="5"
									pattern="[0-9]*"
									inputmode="numeric"
									class="w-full rounded-lg border border-neutral-700 bg-neutral-800 px-4 py-2.5 text-white placeholder-neutral-500 focus:border-blue-500 focus:outline-none disabled:opacity-50"
								/>
							</div>
						</div>

						<!-- Account number card (shown after generating a new account) -->
						{#if accountGenerated}
							<div class="border-t border-neutral-700 pt-4">
								<AccountNumberCard accountNumber={generatedAccountNumber} />
							</div>

							<!-- Generating account spinner -->
						{:else if generatingAccount}
							<div class="flex items-center justify-center border-t border-neutral-700 py-8">
								<div class="flex flex-col items-center gap-2">
									<Loader2 class="h-6 w-6 animate-spin text-blue-500" />
									<p class="text-sm text-neutral-400">Creating your account...</p>
								</div>
							</div>

							<!-- Download options (only shown when not logged in and no account just generated) -->
						{:else if !isLoggedIn}
							<div class="space-y-3 border-t border-neutral-700 pt-4">
								<p class="text-sm font-medium text-neutral-300">Download Option</p>

								<!-- Option 1: Instant download only -->
								<label
									class="flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors {accountOption ===
									'instant'
										? 'border-blue-600 bg-blue-600/10'
										: 'border-neutral-700 hover:border-neutral-600'}"
								>
									<input
										type="radio"
										name="accountOption"
										value="instant"
										bind:group={accountOption}
										disabled={processing}
										class="mt-0.5 accent-blue-600"
									/>
									<div>
										<p class="text-sm font-medium">Instant download only</p>
										<p class="text-xs text-neutral-400">
											No account needed. Purchase cannot be recovered.
										</p>
									</div>
								</label>

								<!-- Option 2: Save to new account -->
								<label
									class="flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors {accountOption ===
									'new_account'
										? 'border-blue-600 bg-blue-600/10'
										: 'border-neutral-700 hover:border-neutral-600'}"
								>
									<input
										type="radio"
										name="accountOption"
										value="new_account"
										bind:group={accountOption}
										disabled={processing}
										class="mt-0.5 accent-blue-600"
									/>
									<div class="flex-1">
										<p class="text-sm font-medium">Save to new account</p>
										<p class="text-xs text-neutral-400">
											Purchase is saved to a new account number.
										</p>
									</div>
								</label>

								{#if accountOption === 'new_account'}
									<div class="ml-6">
										<Button
											type="button"
											variant="outline"
											size="sm"
											disabled={generatingAccount}
											onclick={handleGenerateAccount}
										>
											{#if generatingAccount}
												<Loader2 class="mr-2 h-4 w-4 animate-spin" />
												Generating...
											{:else}
												Generate Account Number
											{/if}
										</Button>
									</div>
								{/if}

								<!-- Option 3: Use existing account -->
								<label
									class="flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors {accountOption ===
									'existing_account'
										? 'border-blue-600 bg-blue-600/10'
										: 'border-neutral-700 hover:border-neutral-600'}"
								>
									<input
										type="radio"
										name="accountOption"
										value="existing_account"
										bind:group={accountOption}
										disabled={processing}
										class="mt-0.5 accent-blue-600"
									/>
									<div class="flex-1">
										<p class="text-sm font-medium">Save to existing account</p>
										<p class="text-xs text-neutral-400">Enter your 16-digit account number.</p>
									</div>
								</label>

								{#if accountOption === 'existing_account'}
									<div class="ml-6">
										<label for="existingAccount" class="mb-1 block text-sm font-medium"
											>Account Number</label
										>
										<input
											id="existingAccount"
											type="text"
											value={existingAccountNumber}
											oninput={(e) =>
												handleExistingAccountInput((e.target as HTMLInputElement).value)}
											onpaste={handleExistingAccountPaste}
											disabled={processing}
											maxlength={19}
											inputmode="numeric"
											class="w-full rounded-lg border border-neutral-700 bg-neutral-800 px-4 py-2.5 font-mono text-white placeholder-neutral-500 focus:border-blue-500 focus:outline-none disabled:opacity-50"
										/>
									</div>
								{/if}
							</div>
						{/if}

						<!-- Error Message -->
						{#if error}
							<div
								class="rounded-lg border border-red-600 bg-red-900/20 px-4 py-3 text-sm text-red-400"
							>
								{error}
							</div>
						{/if}

						<!-- US Person Certification -->
						<label
							class="flex cursor-pointer items-start gap-3 rounded-lg border border-neutral-700 p-3"
						>
							<input
								type="checkbox"
								bind:checked={usCertified}
								disabled={processing}
								class="mt-0.5 accent-blue-600"
							/>
							<span class="text-sm text-neutral-300">I certify I am a US person</span>
						</label>

						<!-- Submit Button -->
						<Button type="submit" disabled={purchaseDisabled} class="w-full" size="lg">
							{#if processing}
								<span class="loading loading-sm loading-spinner"></span>
								Processing...
							{:else}
								Purchase
							{/if}
						</Button>

						<!-- Security Notice -->
						<p class="text-center text-xs text-neutral-500">
							Your payment information is secure and encrypted
						</p>
					</form>
				</div>
			{/if}
		</div>
	</div>
{/if}
